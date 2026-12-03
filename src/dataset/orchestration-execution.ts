import type { AdapterDiagnostic, AdapterRecord, DatasetSourceAdapter } from "./adapter-types.js";
import { AdapterFailure, diagnostic, request, sha256Digest } from "./adapter-sdk.js";
import { computeRunReceiptDigest, DatasetContractError } from "./contracts.js";
import { bindingReceiptCheckpoints } from "./service-binding-checkpoints.js";
import type { DatasetOrchestrationRepository } from "./orchestration-repository.js";
import type { DatasetExecutionBackend, DatasetRunState, ExecutionResult, RegisteredSource } from "./orchestration-types.js";
import { ok } from "./orchestration-result.js";
import { DATASET_CONTRACT_VERSION, type ProcessingPlan, type RunReceipt } from "./types.js";

/**
 * A backend outcome without diagnostics is a completed call whose result is in
 * `data.status`. An uncommitted run that carries diagnostic codes is not ok.
 * First calls and idempotent replays share this rule.
 */
export const ingestRunOk = (state: DatasetRunState) =>
  state.status === "committed" || !state.receipt?.diagnosticCodes?.length;

/** Consume adapter diagnostics before allowing backend execution or receipt publication. */
export async function executeDatasetIngest(
  repo: DatasetOrchestrationRepository,
  backend: DatasetExecutionBackend,
  adapter: DatasetSourceAdapter,
  source: RegisteredSource,
  config: Record<string, unknown>,
  plan: ProcessingPlan,
  state: DatasetRunState,
  now: () => string,
  signal?: AbortSignal,
) {
  const runId = state.runId;
  const records: AdapterRecord[] = [];
  const diagnostics: Array<Omit<AdapterDiagnostic, "code"> & { code: string }> = [];
  try {
    for await (const event of adapter.read({
      ...request(`read:${runId}`, config, { ...source.policy, offline: plan.policy.network === "offline" }),
      checkpoint: source.checkpoint,
      signal,
    })) {
      if (event.kind === "record") records.push(event.record);
      if (event.kind === "diagnostic") {
        diagnostics.push(event.diagnostic);
        if (event.diagnostic.severity === "error") break;
      }
    }
  } catch (error) {
    diagnostics.push(error instanceof AdapterFailure ? error.diagnostic
      : error instanceof DatasetContractError ? {
          code: error.code, message: error.message, severity: "error", operation: "read", retryable: false,
        }
      : diagnostic("read", "ADAPTER_INTERNAL_ERROR", "The adapter could not complete the read."));
  }
  let result: ExecutionResult = diagnostics.some(v => v.severity === "error")
    ? {
        outcome: signal?.aborted ? "cancelled" : "failed",
        attemptedRecords: records.length, committedRecords: 0, rejectedRecords: 0, diagnostics: [],
      }
    : await backend.execute({ plan, records, signal, priorCheckpoint: source.checkpoint });
  // A backend that claims a commit but reports an error may have written data.
  // Record the outcome as unknown: neither a clean commit nor a proven failure.
  if (result.outcome === "committed" && result.diagnostics.some(v => v.severity === "error"))
    result = { ...result, outcome: "ambiguous" };
  const receiptDraft: RunReceipt = {
    contractVersion: DATASET_CONTRACT_VERSION,
    kind: "RunReceipt",
    id: `receipt:${runId}`,
    runId,
    planId: plan.id,
    planDigest: plan.planDigest,
    outcome: result.outcome === "ambiguous" ? "attempted" : result.outcome,
    committed: result.outcome === "committed",
    attemptedRecords: result.attemptedRecords,
    committedRecords: result.committedRecords,
    rejectedRecords: result.rejectedRecords,
    createdAt: now(),
    receiptDigest: sha256Digest("pending"),
    diagnosticCodes: [...diagnostics, ...result.diagnostics].map((v) => v.code),
    ...bindingReceiptCheckpoints(backend.id, source.checkpoint, result),
  };
  const receipt = {
    ...receiptDraft,
    receiptDigest: computeRunReceiptDigest(receiptDraft),
  };
  state = {
    ...state,
    status: result.outcome,
    endedAt: now(),
    receipt,
    ...(result.outcome === "committed"
      ? { lastCommittedReceipt: receipt, checkpoint: result.checkpoint }
      : {}),
    freshness: result.outcome === "committed" ? "current" : "stale",
  };
  await repo.putRun(state);
  if (result.outcome === "committed" && result.artifact)
    await repo.putArtifactRecords(
      result.artifact.id,
      result.artifact.records.map((v) => v.value),
    );
  return ok("ingest", state, {
    ok: ingestRunOk(state),
    diagnostics: [
      ...diagnostics.filter(v => v.severity === "error").map(v => ({
        code: v.code, message: v.message, boundary: "adapter" as const, retryable: v.retryable,
      })),
      ...result.diagnostics.filter(v => v.severity === "error").map(v => ({
        code: v.code, message: v.message, boundary: "backend" as const, retryable: v.retryable,
      })),
    ],
    backend: backend.id,
    degraded: state.degraded,
  });
}
