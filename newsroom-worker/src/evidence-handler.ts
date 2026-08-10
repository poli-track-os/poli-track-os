import { mkdir, mkdtemp, rm, lstat } from "node:fs/promises";
import path from "node:path";
import type {
  ArtifactSource,
  JobHandler,
  KeyUnwrapper,
  MalwareScanner,
  TextChunk,
  WorkerLease,
  WorkerQueue,
  WorkerResult,
} from "./contracts.js";
import { chunkTextFile } from "./chunks.js";
import { decryptEvidenceEnvelope, EVIDENCE_ENVELOPE_FORMAT } from "./evidence-envelope.js";
import { WorkerFailure } from "./errors.js";
import { detectMediaType, isIndexableMediaType } from "./mime.js";

function envelopeContext(derivation: Record<string, unknown>): string | null {
  const value = derivation.envelope_context;
  return derivation.envelope_format === EVIDENCE_ENVELOPE_FORMAT
    && typeof value === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
    ? value : null;
}

async function secureTemporaryRoot(root: string): Promise<void> {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const stat = await lstat(root);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0) {
    throw new WorkerFailure("UNSAFE_TEMPORARY_ROOT", "The worker plaintext directory is not a private directory.");
  }
}

export function createEvidenceHandler(options: {
  queue: WorkerQueue;
  artifactSource: ArtifactSource;
  keyUnwrapper: KeyUnwrapper;
  malwareScanner: MalwareScanner;
  temporaryRoot: string;
  parserVersion: string;
  maximumIndexBytes: number;
}): JobHandler {
  return async (lease, runtime): Promise<WorkerResult> => {
    const context = await options.queue.evidenceContext(lease);
    if (context.verification_state === "rejected") {
      return { evidence_version_id: context.evidence_version_id, verification_state: "rejected", indexed_chunks: 0 };
    }
    const encryptionContext = envelopeContext(context.derivation);
    if (!encryptionContext) {
      throw new WorkerFailure(
        "UNSUPPORTED_ENVELOPE_METADATA",
        "Server-searchable evidence lacks a supported encryption envelope context.",
      );
    }
    await secureTemporaryRoot(options.temporaryRoot);
    const temporaryDirectory = await mkdtemp(path.join(options.temporaryRoot, "evidence-"));
    const encryptedPath = path.join(temporaryDirectory, "artifact.encrypted");
    const plaintextPath = path.join(temporaryDirectory, "artifact.plaintext");
    let key: Buffer | undefined;
    try {
      await runtime.progress({ stage: "evidence.download" });
      const encrypted = await options.artifactSource.download(
        context.blob_path, encryptedPath, context.size_bytes, runtime.signal,
      );
      if (encrypted.sizeBytes !== context.size_bytes || encrypted.sha256 !== context.ciphertext_sha256) {
        const check = await options.queue.recordEvidenceCheck(
          lease, "ciphertext_sha256", false, encrypted.sha256,
          {
            expected_sha256: context.ciphertext_sha256,
            actual_sha256: encrypted.sha256,
            bytes: encrypted.sizeBytes,
            error_code: encrypted.sizeBytes === context.size_bytes ? "DIGEST_MISMATCH" : "SIZE_MISMATCH",
          },
        );
        return { evidence_version_id: context.evidence_version_id, verification_state: check.verification_state, indexed_chunks: 0 };
      }
      await options.queue.recordEvidenceCheck(
        lease, "ciphertext_sha256", true, encrypted.sha256,
        { expected_sha256: context.ciphertext_sha256, actual_sha256: encrypted.sha256, bytes: encrypted.sizeBytes },
      );

      await runtime.progress({ stage: "evidence.decrypt" });
      key = await options.keyUnwrapper.unwrap(context.wrapped_key_ref, runtime.signal);
      let decrypted: { plaintextSha256: string; plaintextSizeBytes: number };
      try {
        decrypted = await decryptEvidenceEnvelope({
          inputPath: encryptedPath,
          outputPath: plaintextPath,
          key,
          encryptionContext,
          maximumPlaintextBytes: context.size_bytes,
          signal: runtime.signal,
        });
      } catch (error) {
        if (error instanceof WorkerFailure && [
          "EVIDENCE_AUTHENTICATION_FAILED", "INVALID_EVIDENCE_ENVELOPE",
          "TRUNCATED_EVIDENCE_ENVELOPE", "UNSUPPORTED_EVIDENCE_ENVELOPE",
        ].includes(error.code)) {
          const check = await options.queue.recordEvidenceCheck(
            lease, "plaintext_sha256", false, encrypted.sha256,
            { expected_sha256: context.plaintext_sha256, error_code: error.code },
          );
          return { evidence_version_id: context.evidence_version_id, verification_state: check.verification_state, indexed_chunks: 0 };
        }
        throw error;
      } finally {
        key.fill(0);
        key = undefined;
      }
      if (decrypted.plaintextSha256 !== context.plaintext_sha256) {
        const check = await options.queue.recordEvidenceCheck(
          lease, "plaintext_sha256", false, decrypted.plaintextSha256,
          {
            expected_sha256: context.plaintext_sha256,
            actual_sha256: decrypted.plaintextSha256,
            bytes: decrypted.plaintextSizeBytes,
            error_code: "DIGEST_MISMATCH",
          },
        );
        return { evidence_version_id: context.evidence_version_id, verification_state: check.verification_state, indexed_chunks: 0 };
      }
      await options.queue.recordEvidenceCheck(
        lease, "plaintext_sha256", true, decrypted.plaintextSha256,
        {
          expected_sha256: context.plaintext_sha256,
          actual_sha256: decrypted.plaintextSha256,
          bytes: decrypted.plaintextSizeBytes,
        },
      );

      await runtime.progress({ stage: "evidence.malware_scan" });
      const scan = await options.malwareScanner.scan(plaintextPath, runtime.signal);
      const scanCheck = await options.queue.recordEvidenceCheck(
        lease, "malware_scan", scan.clean, decrypted.plaintextSha256,
        { engine: scan.engine, signature_version: scan.signatureVersion, result: scan.clean ? "clean" : "found" },
      );
      if (!scan.clean) {
        return { evidence_version_id: context.evidence_version_id, verification_state: scanCheck.verification_state, indexed_chunks: 0 };
      }

      await runtime.progress({ stage: "evidence.mime_validation" });
      const detectedMediaType = await detectMediaType(plaintextPath, context.media_type, runtime.signal);
      const mimeMatches = detectedMediaType === context.media_type;
      const mimeCheck = await options.queue.recordEvidenceCheck(
        lease, "mime_validation", mimeMatches, decrypted.plaintextSha256,
        { declared: context.media_type, detected: detectedMediaType },
      );
      if (!mimeMatches) {
        return { evidence_version_id: context.evidence_version_id, verification_state: mimeCheck.verification_state, indexed_chunks: 0 };
      }

      let indexedChunks = 0;
      let indexStatus = "not_indexable";
      if (isIndexableMediaType(detectedMediaType) && decrypted.plaintextSizeBytes <= options.maximumIndexBytes) {
        indexStatus = "indexed";
        const batch: TextChunk[] = [];
        for await (const chunk of chunkTextFile(plaintextPath, runtime.signal)) {
          batch.push(chunk);
          if (batch.length === 100) {
            await options.queue.storeTextChunks(lease, options.parserVersion, batch.splice(0));
            indexedChunks += 100;
            await runtime.progress({ stage: "evidence.index", current: indexedChunks });
          }
        }
        if (batch.length > 0) {
          const size = batch.length;
          await options.queue.storeTextChunks(lease, options.parserVersion, batch);
          indexedChunks += size;
        }
      } else if (isIndexableMediaType(detectedMediaType)) {
        indexStatus = "skipped_too_large";
      }
      return {
        evidence_version_id: context.evidence_version_id,
        verification_state: mimeCheck.verification_state,
        ciphertext_sha256: encrypted.sha256,
        plaintext_sha256: decrypted.plaintextSha256,
        media_type: detectedMediaType,
        index_status: indexStatus,
        indexed_chunks: indexedChunks,
      };
    } finally {
      key?.fill(0);
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  };
}
