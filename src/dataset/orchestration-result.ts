import { DatasetContractError } from "./contracts.js";
import { DATASET_ORCHESTRATION_VERSION, type DatasetAction, type DatasetResult } from "./orchestration-types.js";

export class DatasetOrchestrationError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly boundary: DatasetResult["diagnostics"][number]["boundary"] = "input",
    readonly retryable = false,
  ) {
    super(message);
    this.name = "DatasetOrchestrationError";
  }
}
export const ok = <T>(
  action: DatasetAction,
  data: T,
  extra: Partial<DatasetResult<T>> = {},
): DatasetResult<T> => ({
  schema: DATASET_ORCHESTRATION_VERSION,
  action,
  ok: true,
  data,
  diagnostics: [],
  ...extra,
});
export const fail = (action: DatasetAction, e: unknown): DatasetResult => {
  const x =
    e instanceof DatasetOrchestrationError
      ? e
      : e instanceof DatasetContractError
        ? new DatasetOrchestrationError(e.code, e.message, "plan")
      : new DatasetOrchestrationError(
          "DATASET_INTERNAL_ERROR",
          e instanceof Error ? e.message : String(e),
          "repository",
        );
  return {
    schema: DATASET_ORCHESTRATION_VERSION,
    action,
    ok: false,
    diagnostics: [
      {
        code: x.code,
        message: x.message,
        boundary: x.boundary,
        retryable: x.retryable,
      },
    ],
  };
};

