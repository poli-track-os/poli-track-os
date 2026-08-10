import { lstat, mkdir, open, realpath } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export type LocalEvidenceDocument = {
  evidenceId: string;
  title: string;
  body: string;
  locator: Record<string, unknown>;
};

export type LocalSearchResult = {
  evidence_id: string;
  title: string;
  excerpt: string;
  locator: Record<string, unknown>;
  rank: number;
};

export class LocalEvidenceIndex {
  private constructor(private readonly database: DatabaseSync) {}

  static async open(databasePath: string): Promise<LocalEvidenceIndex> {
    if (!path.isAbsolute(databasePath)) throw new Error("INDEX_PATH_MUST_BE_ABSOLUTE");
    const parent = await realpath(await ensureDirectory(path.dirname(databasePath)));
    const resolved = path.join(parent, path.basename(databasePath));
    if (resolved !== path.resolve(databasePath)) throw new Error("UNSAFE_INDEX_PATH");
    try {
      const stat = await lstat(resolved);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("UNSAFE_INDEX_FILE");
      if ((stat.mode & 0o077) !== 0) throw new Error("INDEX_FILE_PERMISSIONS_TOO_BROAD");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const handle = await open(resolved, "wx", 0o600);
      await handle.close();
    }
    const database = new DatabaseSync(resolved, {
      allowExtension: false,
      enableDoubleQuotedStringLiterals: false,
      enableForeignKeyConstraints: true,
    });
    database.exec(`
      PRAGMA journal_mode = DELETE;
      PRAGMA synchronous = FULL;
      PRAGMA secure_delete = ON;
      PRAGMA temp_store = MEMORY;
      CREATE VIRTUAL TABLE IF NOT EXISTS evidence_fts USING fts5(
        evidence_id UNINDEXED,
        title,
        body,
        locator_json UNINDEXED,
        tokenize = 'unicode61 remove_diacritics 2'
      );
      PRAGMA trusted_schema = OFF;
    `);
    return new LocalEvidenceIndex(database);
  }

  upsert(document: LocalEvidenceDocument): void {
    validateDocument(document);
    const locator = JSON.stringify(document.locator);
    if (Buffer.byteLength(locator) > 64 * 1024) throw new Error("LOCATOR_TOO_LARGE");
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.database.prepare("DELETE FROM evidence_fts WHERE evidence_id = ?").run(document.evidenceId);
      this.database.prepare("INSERT INTO evidence_fts(evidence_id, title, body, locator_json) VALUES (?, ?, ?, ?)")
        .run(document.evidenceId, document.title, document.body, locator);
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  remove(evidenceId: string): void {
    validateEvidenceId(evidenceId);
    this.database.prepare("DELETE FROM evidence_fts WHERE evidence_id = ?").run(evidenceId);
  }

  search(query: string, limit = 20): LocalSearchResult[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new Error("INVALID_SEARCH_LIMIT");
    const match = safeFtsQuery(query);
    const rows = this.database.prepare(`
      SELECT evidence_id, title,
             snippet(evidence_fts, 2, '', '', ' … ', 24) AS excerpt,
             locator_json, bm25(evidence_fts) AS rank
      FROM evidence_fts WHERE evidence_fts MATCH ? ORDER BY rank, evidence_id LIMIT ?
    `).all(match, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      evidence_id: String(row.evidence_id),
      title: String(row.title),
      excerpt: String(row.excerpt),
      locator: JSON.parse(String(row.locator_json)) as Record<string, unknown>,
      rank: Number(row.rank),
    }));
  }

  close(): void {
    this.database.close();
  }
}

async function ensureDirectory(directory: string): Promise<string> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0) {
    throw new Error("INDEX_DIRECTORY_PERMISSIONS_TOO_BROAD");
  }
  return directory;
}

function validateDocument(document: LocalEvidenceDocument): void {
  validateEvidenceId(document.evidenceId);
  if (!document.title || document.title.length > 1_000) throw new Error("INVALID_EVIDENCE_TITLE");
  if (!document.body || Buffer.byteLength(document.body) > 16 * 1024 * 1024) throw new Error("INVALID_EVIDENCE_BODY");
  if (!document.locator || Array.isArray(document.locator)) throw new Error("INVALID_EVIDENCE_LOCATOR");
}

function validateEvidenceId(value: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(value)) throw new Error("INVALID_EVIDENCE_ID");
}

function safeFtsQuery(value: string): string {
  const tokens = value.normalize("NFKC").match(/[\p{L}\p{N}_-]+/gu)?.slice(0, 20) ?? [];
  if (!tokens.length) throw new Error("INVALID_SEARCH_QUERY");
  return tokens.map((token) => `"${token.replaceAll('"', '""')}"*`).join(" AND ");
}
