import pg from "pg";
import {
  parseCheckResult,
  parseChunksResult,
  parseAnalysisResult,
  parseDriveContext,
  parseDriveWatchContext,
  parseEvidenceContext,
  parseHeartbeat,
  parseLease,
  parseState,
  type EvidenceContext,
  type AnalysisResult,
  type DriveContext,
  type DriveWatchContext,
  type SafeFailure,
  type SafeProgress,
  type TextChunk,
  type WorkerLease,
  type WorkerQueue,
  type WorkerResult,
} from "./contracts.js";

const { Pool } = pg;

export class PostgresWorkerQueue implements WorkerQueue {
  readonly #pool: pg.Pool;
  readonly #workerIdentity: string;
  readonly #jobTypes: WorkerLease["job_type"][];

  constructor(databaseUrl: string, workerIdentity: string, jobTypes: readonly WorkerLease["job_type"][]) {
    if (jobTypes.length < 1 || jobTypes.length > 10 || new Set(jobTypes).size !== jobTypes.length) {
      throw new Error("INVALID_WORKER_JOB_TYPES");
    }
    this.#workerIdentity = workerIdentity;
    this.#jobTypes = [...jobTypes];
    this.#pool = new Pool({
      connectionString: databaseUrl,
      max: 4,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      application_name: "poli-track-newsroom-worker",
    });
  }

  async #call<T>(sql: string, values: unknown[], parse: (value: unknown) => T): Promise<T> {
    const client = await this.#pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE newsroom_worker");
      await client.query("SET LOCAL statement_timeout = '30s'");
      const result = await client.query<{ value: unknown }>(sql, values);
      if (result.rowCount !== 1) throw new Error("WORKER_DATABASE_CONTRACT_VIOLATION");
      const parsed = parse(result.rows[0]?.value);
      await client.query("COMMIT");
      return parsed;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async lease(workerIdentity: string, leaseSeconds: number): Promise<WorkerLease | null> {
    if (workerIdentity !== this.#workerIdentity) throw new Error("WORKER_IDENTITY_MISMATCH");
    return this.#call(
      "SELECT public.newsroom_worker_lease($1, $2::text[], $3)::jsonb AS value",
      [this.#workerIdentity, this.#jobTypes, leaseSeconds],
      parseLease,
    );
  }

  async start(lease: WorkerLease, leaseSeconds: number): Promise<{ state: "running" | "cancelled" }> {
    const value = await this.#call(
      "SELECT public.newsroom_worker_start($1::uuid, $2, $3, $4)::jsonb AS value",
      [lease.job_id, this.#workerIdentity, lease.lease_token, leaseSeconds], parseState,
    );
    if (value.state !== "running" && value.state !== "cancelled") throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
    return { state: value.state };
  }

  heartbeat(lease: WorkerLease, progress: SafeProgress, leaseSeconds: number): Promise<{ cancel_requested: boolean }> {
    return this.#call(
      "SELECT public.newsroom_worker_heartbeat($1::uuid, $2, $3, $4::jsonb, $5)::jsonb AS value",
      [lease.job_id, this.#workerIdentity, lease.lease_token, JSON.stringify(progress), leaseSeconds], parseHeartbeat,
    );
  }

  async complete(lease: WorkerLease, result: WorkerResult): Promise<{ state: "completed" | "cancelled" }> {
    const functionName = lease.job_type === "evidence_verify"
      ? "newsroom_worker_complete"
      : lease.job_type === "connector_watch_renew"
        ? "newsroom_worker_drive_watch_complete"
        : ["connector_browse", "connector_sync"].includes(lease.job_type)
          ? "newsroom_worker_drive_complete" : "newsroom_worker_complete";
    const value = await this.#call(
      `SELECT public.${functionName}($1::uuid, $2, $3, $4::jsonb)::jsonb AS value`,
      [lease.job_id, this.#workerIdentity, lease.lease_token, JSON.stringify(result)], parseState,
    );
    if (value.state !== "completed" && value.state !== "cancelled") throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
    return { state: value.state };
  }

  async fail(
    lease: WorkerLease,
    failure: SafeFailure,
    retryable: boolean,
    retryDelaySeconds: number,
  ): Promise<{ state: string }> {
    const value = await this.#call(
      "SELECT public.newsroom_worker_fail($1::uuid, $2, $3, $4::jsonb, $5, $6)::jsonb AS value",
      [lease.job_id, this.#workerIdentity, lease.lease_token, JSON.stringify(failure), retryable, retryDelaySeconds],
      parseState,
    );
    return { state: value.state };
  }

  evidenceContext(lease: WorkerLease): Promise<EvidenceContext> {
    return this.#call(
      "SELECT public.newsroom_worker_evidence_context($1::uuid, $2, $3)::jsonb AS value",
      [lease.job_id, this.#workerIdentity, lease.lease_token], parseEvidenceContext,
    );
  }

  analysisResult(lease: WorkerLease): Promise<AnalysisResult> {
    return this.#call(
      "SELECT public.newsroom_worker_analysis_result($1::uuid, $2, $3)::jsonb AS value",
      [lease.job_id, this.#workerIdentity, lease.lease_token],
      (value) => parseAnalysisResult(value, lease),
    );
  }

  driveContext(lease: WorkerLease): Promise<DriveContext> {
    return this.#call(
      "SELECT public.newsroom_worker_drive_context($1::uuid, $2, $3)::jsonb AS value",
      [lease.job_id, this.#workerIdentity, lease.lease_token], parseDriveContext,
    );
  }

  driveWatchContext(lease: WorkerLease): Promise<DriveWatchContext> {
    return this.#call(
      "SELECT public.newsroom_worker_drive_watch_context($1::uuid, $2, $3)::jsonb AS value",
      [lease.job_id, this.#workerIdentity, lease.lease_token], parseDriveWatchContext,
    );
  }

  async rotateDriveSecret(
    lease: WorkerLease,
    connectorId: string,
    oldReference: string,
    newReference: string,
  ): Promise<void> {
    const value = await this.#call(
      "SELECT public.newsroom_worker_drive_secret_rotate($1::uuid,$2,$3,$4::uuid,$5,$6)::jsonb AS value",
      [lease.job_id, this.#workerIdentity, lease.lease_token, connectorId, oldReference, newReference],
      (candidate) => candidate,
    );
    if (typeof value !== "object" || value === null || Array.isArray(value)
        || (value as Record<string, unknown>).connector_id !== connectorId
        || (value as Record<string, unknown>).rotated !== true) {
      throw new Error("INVALID_WORKER_DATABASE_RESPONSE");
    }
  }

  recordEvidenceCheck(
    lease: WorkerLease,
    checkType: "ciphertext_sha256" | "plaintext_sha256" | "malware_scan" | "mime_validation" | "locator_validation",
    passed: boolean,
    inputSha256: string,
    detail: Record<string, unknown>,
  ): Promise<{ verification_state: "pending_hash" | "malware_scan" | "verified" | "rejected" }> {
    return this.#call(
      "SELECT public.newsroom_worker_record_evidence_check($1::uuid, $2, $3, $4, $5, $6, $7::jsonb)::jsonb AS value",
      [lease.job_id, this.#workerIdentity, lease.lease_token, checkType, passed, inputSha256, JSON.stringify(detail)],
      parseCheckResult,
    );
  }

  storeTextChunks(
    lease: WorkerLease,
    parserVersion: string,
    chunks: TextChunk[],
  ): Promise<{ inserted: number; reused: number; chunk_count: number }> {
    return this.#call(
      "SELECT public.newsroom_worker_store_text_chunks($1::uuid, $2, $3, $4, $5::jsonb)::jsonb AS value",
      [lease.job_id, this.#workerIdentity, lease.lease_token, parserVersion, JSON.stringify(chunks)],
      parseChunksResult,
    );
  }

  close(): Promise<void> {
    return this.#pool.end();
  }

  async health(): Promise<void> {
    const client = await this.#pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE newsroom_worker");
      await client.query("SET LOCAL statement_timeout = '5s'");
      const result = await client.query<{ healthy: number }>("SELECT 1 AS healthy");
      if (result.rowCount !== 1 || result.rows[0]?.healthy !== 1) {
        throw new Error("WORKER_DATABASE_HEALTH_FAILED");
      }
      await client.query("ROLLBACK");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
