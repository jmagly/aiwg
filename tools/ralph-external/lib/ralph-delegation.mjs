// Resolve every native Ralph cycle before handing options to the provider launcher.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { importImpl } from '../../_resolve-impl.mjs';

// In-memory correlation only. Durable observations live solely in activity_log.
const attempts = new WeakMap();
export async function beginRalphTelemetry(owner, state, routing) {
  try {
    const { startWorkerTelemetry } = await importImpl(import.meta.url, 'activity-log/routing-telemetry.js');
    attempts.set(routing, await startWorkerTelemetry(routing, state.loopId ?? null, owner.projectRoot));
  } catch { /* Telemetry must not prevent launch. */ }
}

export async function routeRalphWorker(owner, state, outputDir, assignment = state.objective) {
  const { resolveDelegation } = await importImpl(import.meta.url, 'models/delegation.js');
  const provider = state.config.provider ?? owner.providerAdapter?.getName() ?? 'claude';
  let record;
  try {
    ({ record } = await resolveDelegation({ orchestrator: 'ralph', workerId: state.loopId ?? 'ralph-worker',
      assignment, provider, cwd: owner.projectRoot,
      requestedTier: state.config.workerTier, model: state.config.model,
      election: state.config.modelElection, premiumAuthorized: state.config.modelElection === 'user' }));
  } catch (error) {
    // A custom or project-local provider has no tier catalog, so no tier can be
    // resolved or enforced. Launch with the operator's explicit pin, or the
    // provider's own default, and record that tier policy did not apply. Every
    // other refusal (ceiling, flagship, premium) still fails the cycle.
    if (!/^Worker tier selection is unavailable for provider /.test(error?.message ?? '')) throw error;
    record = { version: 1, orchestrator: 'ralph', workerId: state.loopId ?? 'ralph-worker', role: null,
      requested_tier: state.config.workerTier ?? null, resolved_tier: null, resolved_model: state.config.model ?? null,
      wrapper: null, strategy: null, max_auto_tier: null, election: state.config.modelElection ?? null,
      tier_policy: 'unavailable',
      warnings: [`Tier policy is unavailable for provider ${provider}; launching with ${state.config.model ? 'the explicit model pin' : 'the provider default model'}.`] };
  }
  await beginRalphTelemetry(owner, state, record);
  await writeFile(join(outputDir, 'routing.json'), JSON.stringify(record, null, 2) + '\n');
  return record;
}

export async function finishRalphTelemetry(owner, state, outputDir, routing, result = {}) {
  try {
    const entry = attempts.get(routing);
    if (!entry) return;
    const { finishWorkerTelemetry, nativeWorkerMeasurement, recordOrchestratorContext } = await importImpl(import.meta.url, 'activity-log/routing-telemetry.js');
    await finishWorkerTelemetry(entry, nativeWorkerMeasurement(result), owner.projectRoot);
    if (state.loopId) await recordOrchestratorContext(state.loopId, [], owner.projectRoot);
  } catch { /* Preserve the worker's result or original error. */ }
}

/** Called only after the conductor's analyzer has consumed this session's latest attempt. */
export async function markRalphResultUsed(owner, sessionId) {
  try {
    const { markLatestWorkerTelemetry } = await importImpl(import.meta.url, 'activity-log/routing-telemetry.js');
    await markLatestWorkerTelemetry(sessionId, undefined, owner.projectRoot);
  } catch { /* Missing activity evidence cannot prove use. */ }
}
