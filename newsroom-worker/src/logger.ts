export type LogLevel = "info" | "warn" | "error";

const safeFields = new Set([
  "event", "worker_identity", "job_id", "job_type", "attempt", "state",
  "code", "stage", "duration_ms", "retryable", "retry_delay_seconds",
]);

export function log(level: LogLevel, fields: Record<string, unknown>): void {
  const entry: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level,
    service: "newsroom-worker",
  };
  for (const [key, value] of Object.entries(fields)) {
    if (safeFields.has(key) && value !== undefined) entry[key] = value;
  }
  process.stdout.write(`${JSON.stringify(entry)}\n`);
}
