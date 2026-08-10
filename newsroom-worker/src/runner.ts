import type { JobHandler, SafeProgress, WorkerLease, WorkerQueue } from "./contracts.js";
import { safeFailure, WorkerFailure } from "./errors.js";
import { log } from "./logger.js";

export class WorkerRunner {
  readonly #queue: WorkerQueue;
  readonly #workerIdentity: string;
  readonly #leaseSeconds: number;
  readonly #heartbeatMilliseconds: number;
  readonly #pollMilliseconds: number;
  readonly #handlers: ReadonlyMap<string, JobHandler>;
  #stopping = false;

  constructor(options: {
    queue: WorkerQueue;
    workerIdentity: string;
    leaseSeconds: number;
    heartbeatSeconds: number;
    pollMilliseconds: number;
    handlers: ReadonlyMap<string, JobHandler>;
  }) {
    this.#queue = options.queue;
    this.#workerIdentity = options.workerIdentity;
    this.#leaseSeconds = options.leaseSeconds;
    this.#heartbeatMilliseconds = options.heartbeatSeconds * 1000;
    this.#pollMilliseconds = options.pollMilliseconds;
    this.#handlers = options.handlers;
  }

  stop(): void {
    this.#stopping = true;
  }

  async runOnce(): Promise<"idle" | "completed" | "cancelled" | "failed" | "retry_scheduled"> {
    const lease = await this.#queue.lease(this.#workerIdentity, this.#leaseSeconds);
    if (!lease) return "idle";
    const startedAt = Date.now();
    log("info", {
      event: "job_leased", worker_identity: this.#workerIdentity,
      job_id: lease.job_id, job_type: lease.job_type, attempt: lease.attempt,
    });
    const start = await this.#queue.start(lease, this.#leaseSeconds);
    if (start.state === "cancelled") return "cancelled";
    const handler = this.#handlers.get(lease.job_type);
    if (!handler) {
      const failure = new WorkerFailure("UNSUPPORTED_JOB_TYPE", "No executor is installed for this job type.");
      await this.#queue.fail(lease, { code: failure.code, message: failure.message }, false, 30);
      return "failed";
    }

    const abortController = new AbortController();
    let cancelled = false;
    let heartbeatFailure: unknown;
    let latestProgress: SafeProgress = { stage: "running" };
    let heartbeatChain = Promise.resolve();
    const heartbeat = (progress: SafeProgress): Promise<void> => {
      latestProgress = progress;
      heartbeatChain = heartbeatChain.then(async () => {
        if (abortController.signal.aborted) return;
        const response = await this.#queue.heartbeat(lease, progress, this.#leaseSeconds);
        if (response.cancel_requested) {
          cancelled = true;
          abortController.abort(new DOMException("Cancelled", "AbortError"));
        }
      }).catch((error: unknown) => {
        heartbeatFailure = error;
        abortController.abort(new DOMException("Lease heartbeat failed", "AbortError"));
      });
      return heartbeatChain;
    };
    const timer = setInterval(() => void heartbeat(latestProgress), this.#heartbeatMilliseconds);
    timer.unref();

    try {
      const result = await handler(lease, {
        signal: abortController.signal,
        progress: async (progress) => {
          await heartbeat(progress);
          if (abortController.signal.aborted) throw abortController.signal.reason;
        },
      });
      clearInterval(timer);
      await heartbeatChain;
      if (cancelled) return "cancelled";
      if (heartbeatFailure) throw heartbeatFailure;
      const completion = await this.#queue.complete(lease, result);
      log("info", {
        event: "job_finished", worker_identity: this.#workerIdentity,
        job_id: lease.job_id, job_type: lease.job_type, attempt: lease.attempt,
        state: completion.state, duration_ms: Date.now() - startedAt,
      });
      return completion.state;
    } catch (error) {
      clearInterval(timer);
      await heartbeatChain;
      if (cancelled) return "cancelled";
      const failure = safeFailure(heartbeatFailure ?? error);
      let state = "failed";
      try {
        const result = await this.#queue.fail(
          lease, { code: failure.code, message: failure.message },
          failure.retryable, failure.retryDelaySeconds,
        );
        state = result.state;
      } catch {
        state = "lease_lost";
      }
      log("error", {
        event: "job_failed", worker_identity: this.#workerIdentity,
        job_id: lease.job_id, job_type: lease.job_type, attempt: lease.attempt,
        state, code: failure.code, retryable: failure.retryable,
        retry_delay_seconds: failure.retryDelaySeconds,
        duration_ms: Date.now() - startedAt,
      });
      return state === "created" ? "retry_scheduled" : "failed";
    }
  }

  async runForever(): Promise<void> {
    while (!this.#stopping) {
      let state: Awaited<ReturnType<WorkerRunner["runOnce"]>> = "idle";
      try {
        state = await this.runOnce();
      } catch (error) {
        const failure = safeFailure(error);
        log("error", {
          event: "worker_loop_error", worker_identity: this.#workerIdentity,
          code: failure.code, retryable: true,
        });
      }
      if (state === "idle" && !this.#stopping) {
        await new Promise<void>((resolve) => setTimeout(resolve, this.#pollMilliseconds));
      }
    }
  }
}
