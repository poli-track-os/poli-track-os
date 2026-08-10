import {
  ANALYSIS_JOB_TYPES,
  type AnalysisWorkerQueue,
  type JobHandler,
} from "./contracts.js";

export function createAnalysisHandler(options: { queue: AnalysisWorkerQueue }): JobHandler {
  return async (lease, runtime) => {
    if (!ANALYSIS_JOB_TYPES.includes(lease.job_type as typeof ANALYSIS_JOB_TYPES[number])) {
      throw new Error("INVALID_ANALYSIS_JOB_TYPE");
    }
    await runtime.progress({ stage: "analysis.query" });
    const result = await options.queue.analysisResult(lease);
    await runtime.progress({
      stage: "analysis.result_ready", current: result.items.length, total: result.items.length,
    });
    return result;
  };
}
