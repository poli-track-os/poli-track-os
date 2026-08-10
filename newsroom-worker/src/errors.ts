export class WorkerFailure extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly retryDelaySeconds: number;

  constructor(code: string, message: string, options?: { retryable?: boolean; retryDelaySeconds?: number; cause?: unknown }) {
    super(message, { cause: options?.cause });
    this.name = "WorkerFailure";
    this.code = code;
    this.retryable = options?.retryable ?? false;
    this.retryDelaySeconds = options?.retryDelaySeconds ?? 30;
  }
}

export function safeFailure(error: unknown): WorkerFailure {
  if (error instanceof WorkerFailure) return error;
  if (error instanceof DOMException && error.name === "AbortError") {
    return new WorkerFailure("JOB_ABORTED", "The job was cancelled or its lease was lost.");
  }
  return new WorkerFailure("UNHANDLED_WORKER_ERROR", "The worker encountered an unexpected failure.", {
    retryable: true,
    retryDelaySeconds: 60,
    cause: error,
  });
}

const SAFE_ERROR_CODE = /^[A-Z][A-Z0-9_]{2,79}$/;

export function startupErrorCode(error: unknown): string {
  const candidate = error instanceof WorkerFailure
    ? error.code
    : error instanceof Error
      ? error.message
      : "";
  return SAFE_ERROR_CODE.test(candidate) ? candidate : "WORKER_STARTUP_FAILED";
}
