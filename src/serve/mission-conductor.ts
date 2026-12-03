/**
 * Mission Conductor (#1546).
 *
 * A Mission is the cross-stack dynamic-orchestration primitive (naming per
 * #1536): one durable, audited conductor fans worker cycles out across
 * *heterogeneous* agentic stacks (Claude ↔ Codex ↔ …) and aggregates results.
 * In-stack primitives (Claude's Workflow tool, Codex `/goal`) are the in-stack
 * WORKERS a Mission dispatches to — not substitutes for the conductor.
 *
 * This builds on the proven substrate (no new transport):
 *   - `routeMission()` (agent-router.ts) selects an executor by `ExecutorFilter`.
 *   - executors advertise their stack via the `runtime:<name>` capability
 *     (slice-1 convention; see agent-router cross-stack test).
 *   - StackAdapter (stack-adapters.ts) maps a worker cycle onto a stack's
 *     native primitive and supplies the `runtime:<name>` token to filter on.
 *
 * RETAINED-OWNERSHIP INVARIANT (non-negotiable, #1537 ADR, cross-stack):
 * the conductor owns the bookkeeping — activity log, best-output selection,
 * cost tracking, crash-resilient checkpoint/resume — IDENTICALLY regardless of
 * which stack each worker ran on. The native primitive drives worker mechanism
 * only; it never owns gates, durability, or provenance.
 *
 * @implements #1546
 */

import { MissionGrowth, prepareMissionGrowth, type MissionGrowthPolicy, type MissionGrowthLedger, type EvaluateMissionGrowth } from './mission-growth.js';
import { prepareRecovery, retryCycle, recordMissionFailure, completeMissionIdentity, type MissionRecoveryPolicy } from './mission-recovery.js';
import { prepareMissionLoops, runMissionLoop, loopFailure, type MissionLoopV1, type MissionLoopResultV1, type LoopIteration, type VerifyMissionLoop } from './mission-loop.js';
import { prepareStepRouting } from '../flow/step-routing.js';
import type { ContractedStep, StepRoutingV1, FlowRoutingReport } from '../flow/step-contracts.js';
import { declaredDependencies, MissionDependencies, type AuthorizeMissionRetry, type MissionRecovery, type MissionRetryEvidence } from './mission-dependencies.js';
import { routeMission } from './agent-router.js';
import { routeCycleWorker, type CycleSelection, type RoutedWorkerInvocation } from './cycle-delegation.js';
import { markLatestWorkerTelemetry, runRoutedWorker, completeConductorTelemetry, type WorkerTelemetryResult, type ObserveOrchestratorContext } from '../activity-log/routing-telemetry.js';
import type { ExecutorRegistration } from './executor-registry.js';
import { StackAdapterRegistry } from './stack-adapters.js';
import type { GraphExecutionMetadata, GraphRunIdentity } from '../flow/graph-metadata.js';
import { assertMissionWorkerHandoff } from '../mission-protocol/codecs.js';
import { lookupEffect, reconcileEffect, recordIntent, type EffectLedger, type EffectReceipt } from '../effects/ledger.js';
import { createVerifierRegistry } from '../effects/verifiers/registry.js';
import { fileDigestVerifier } from '../effects/verifiers/file.js';
import { annotateMissionFailure, copyFailureModes, type FailureModeLabel } from './failure-modes.js';
import type { WorkerResult, WorkerDirectResult } from '../mission-protocol/types.js';
export { summarizeMissionLedger } from './mission-summary.js';

/** A single worker cycle within a Mission — runs on exactly one stack. */
export interface WorkerCycle extends CycleSelection, ContractedStep {
  id: string;
  loop?: MissionLoopV1;
  /** Explicit prerequisite cycle IDs; omission retains legacy sequential behavior. */
  dependsOn?: string[];
  /** Declared JSON inputs used by opt-in input identity. */
  inputs?: Record<string, unknown>;
  /** Which stack runs this worker (resolved to a `runtime:<name>` filter). */
  runtime: string;
  /** The worker task the dispatched executor drives via its native primitive. */
  prompt: string;
  /** Additional capabilities the executor must advertise (beyond the runtime). */
  requiredCapabilities?: string[];
  /** Long-running workers require the `resumable` capability (per ADR §3). */
  longRunning?: boolean;
  /** The worker's sole effect. The conductor records intent before dispatch and verifies completion.
   * Host-supplied digests must describe the intended bytes and, for replacement, the pre-write bytes. */
  fileEffect?: { target: string; payloadDigest: string; previousDigest?: string };
  /** Graph node projection. Present only for GraphPlaybook missions. */
  graph?: Omit<GraphExecutionMetadata, 'schemaVersion' | 'graphId' | 'graphVersion' | 'runId' | 'nodeRunId'> & {
    nodeRunId?: string;
  };
}

/** A Mission: a goal + measurable completion criterion + worker cycles. */
export interface MissionPlan {
  growthPolicy?: MissionGrowthPolicy;
  /** Versioned opt-in retry context and identity invalidation. */
  recoveryPolicy?: MissionRecoveryPolicy;
  missionId: string;
  goal: string;
  /** Measurable completion criterion (per the vague-discretion rule). */
  completionCriterion: string;
  cycles: WorkerCycle[];
  /** Opt-in revision 1: conductor owns typed step routing. */
  flowRouting?: StepRoutingV1;
  /** Required when any cycle is projected from a GraphPlaybook. */
  graph?: GraphRunIdentity;
}

/** Outcome of dispatching one worker cycle. */
export interface CycleResult {
  loop?: MissionLoopResultV1;
  /** SHA-256 of declared spec, inputs and parent identities, only when opted in. */
  inputIdentity?: string;
  /** Advisory MAST v1 labels, supplied with trace evidence; absence means unlabeled. */
  failureModes?: FailureModeLabel[];
  cycleId: string;
  runtime: string;
  primitive: string;
  executorId?: string;
  /** True when an executor advertising the cycle's runtime was selected. */
  routed: boolean;
  reason: string;
  output?: string;
  /** Existing adapter/verifier result, retained without creating an acceptance store. */
  workerResult?: WorkerResult | WorkerDirectResult;
  /** Runtime-agnostic cost units (e.g. output tokens) for cross-stack aggregation. */
  cost: number;
  graph?: GraphExecutionMetadata;
}

/**
 * Conductor-side ledger. The retained-ownership invariant means every field
 * here is populated the same way regardless of which stack ran each worker.
 */
export interface MissionLedger {
  growth?: MissionGrowthLedger;
  missionId: string;
  goal: string;
  completionCriterion: string;
  /** Mode of this conductor pass. Absent on legacy ledgers. */
  executionMode?: 'plan-only' | 'executed';
  /** Scorer used by this pass; null means best-output selection is unavailable. */
  scorerId?: string | null;
  /** Append-only audit trail (one line per conductor decision/observation). */
  activityLog: string[];
  cycles: CycleResult[];
  /** Cross-stack cost aggregation. */
  totalCost: number;
  /** Best-output selection (REF-015) across the cycles that produced output. */
  bestOutput?: { cycleId: string; runtime: string; output: string; score: number };
  /** Crash-resilient checkpoint: which cycles completed vs. remain. */
  checkpoint: { completed: string[]; pending: string[]; failed: string[]; blocked?: string[]; preserved?: string[] };
  /** Present only for missions declaring dependencies. */
  recovery?: MissionRecovery;
  /** Separate terminal, coverage and strict measures, only for opted-in flows. */
  flowRouting?: FlowRoutingReport;
  /** Distinct stacks a worker actually ran on. */
  runtimesUsed: string[];
  /** Optional for ordinary Missions; required for GraphPlaybook projections. */
  graph?: GraphRunIdentity;
}

/**
 * Runs a single dispatched worker on its selected executor. The real seam to
 * `aiwg serve`'s dispatch-router + WS event stream plugs in here; tests inject
 * a fake. Without a worker, planning marks the cycle as routed-but-not-executed so the
 * conductor is honest about what is wired vs. pending the live transport.
 */
export type RunWorker = (
  cycle: WorkerCycle,
  executor: ExecutorRegistration,
  invocation: RoutedWorkerInvocation & { retry?: MissionRetryEvidence; stepInputs?: Record<string, unknown>; loop?: LoopIteration },
) => (WorkerTelemetryResult & { cost?: number; workerResult?: CycleResult['workerResult']; nextStep?: string })
  | Promise<WorkerTelemetryResult & { cost?: number; workerResult?: CycleResult['workerResult']; nextStep?: string }>;

/** Scores a worker output against the mission's outcome; higher is better. */
export type ScoreOutput = (result: CycleResult) => number;

export interface ConductorOptions {
  observeOrchestratorContext?: ObserveOrchestratorContext;
  verifyLoop?: VerifyMissionLoop;
  /** Evaluate completed evidence before appending an opt-in dependency batch. */
  evaluateGrowth?: EvaluateMissionGrowth;
  /** Optional host diagnosis of a recorded failure; never changes retry or recovery policy. */
  labelFailure?: (failure: Readonly<CycleResult>) => FailureModeLabel[] | undefined;
  /** Host checks predecessor evidence and resolves remaining launcher health/attempt budgets. */
  authorizeRetry?: AuthorizeMissionRetry;
  cwd?: string;
  adapters?: StackAdapterRegistry;
  /** Worker execution seam (default: plan-only, no execution). */
  runWorker?: RunWorker;
  /** Outcome scorer (e.g. executable checks). Without one, no best output is reported. */
  scoreOutput?: ScoreOutput;
  /** Stable evaluator identity/version. Defaults to 'custom' when scoreOutput is supplied. */
  scorerId?: string;
  /** Resume from a prior ledger's checkpoint (skip already-completed cycles). */
  resumeFrom?: MissionLedger;
  /** Host-owned durable ledger for cycles declaring a file effect; its projectDir bounds file reads. */
  effectLedger?: EffectLedger;
}

/**
 * The cross-stack Mission conductor. Decomposes a Mission into worker cycles,
 * dispatches each to an executor of the chosen runtime via `routeMission`, and
 * retains all bookkeeping conductor-side regardless of stack.
 */
export class MissionConductor {
  private adapters: StackAdapterRegistry;
  private runWorker?: RunWorker;
  private scoreOutput?: ScoreOutput;
  private scorerId: string | null;
  private effectLedger?: EffectLedger;

  constructor(private readonly opts: ConductorOptions = {}) {
    this.adapters = opts.adapters ?? new StackAdapterRegistry();
    this.runWorker = opts.runWorker;
    this.scoreOutput = opts.scoreOutput;
    this.scorerId = opts.scoreOutput ? (opts.scorerId ?? 'custom') : null;
    this.effectLedger = opts.effectLedger;
  }

  /**
   * Conduct a Mission across the given executor pool. Returns the ledger.
   * `resumeFrom` (if given) skips cycles already marked completed — the
   * crash-resilient resume path; their prior results are carried forward.
   */
  async conduct(plan: MissionPlan, pool: ExecutorRegistration[], resumeFrom?: MissionLedger): Promise<MissionLedger> {
    const flow = prepareStepRouting(plan, resumeFrom);
    // Typed flow routing (#4590) and evaluate-then-grow (#4589) are separate opt-in modes.
    if (flow && plan.growthPolicy) {
      throw new Error('MISSION_MODE_CONFLICT: a typed flow with explicit routing cannot also declare a growth policy');
    }
    if (flow) plan = flow.plan;
    else plan = prepareMissionGrowth(plan, resumeFrom);
    plan = prepareMissionLoops(plan, resumeFrom);
    const ordered = flow ? undefined : declaredDependencies(plan, resumeFrom);
    assertMissionWorkerHandoff(plan, 'mission-conductor');
    for (const cycle of plan.cycles) assertMissionWorkerHandoff(cycle, 'mission-conductor');
    if (resumeFrom) {
      assertMissionWorkerHandoff(resumeFrom, 'mission-conductor');
      for (const cycle of resumeFrom.cycles) {
        assertMissionWorkerHandoff(cycle, 'mission-conductor');
        copyFailureModes(cycle.failureModes);
      }
    }
    if (plan.cycles.some((cycle) => cycle.graph) && !plan.graph) {
      throw new Error('Graph-projected worker cycles require MissionPlan.graph identity.');
    }
    resumeFrom = prepareRecovery(plan, ordered, resumeFrom);
    const carried = new Map<string, CycleResult>();
    if (resumeFrom) {
      for (const c of resumeFrom.cycles) {
        if (resumeFrom.checkpoint.completed.includes(c.cycleId)) carried.set(c.cycleId, c);
      }
    }

    const ledger: MissionLedger = {
      missionId: plan.missionId,
      goal: plan.goal,
      completionCriterion: plan.completionCriterion,
      executionMode: this.runWorker ? 'executed' : 'plan-only',
      scorerId: this.scorerId,
      activityLog: [],
      cycles: [],
      totalCost: 0,
      checkpoint: { completed: [], pending: [], failed: [] },
      runtimesUsed: [],
      ...(plan.graph ? { graph: structuredClone(plan.graph) } : {}),
    };

    ledger.activityLog.push(
      `mission ${plan.missionId} start — goal: ${plan.goal} — ${plan.cycles.length} cycle(s)` +
        ` — mode: ${ledger.executionMode}, scorer: ${ledger.scorerId ?? '(none)'}` +
        (resumeFrom ? ` (resume: ${carried.size} carried)` : ''),
    );

    const dependencies = ordered ? new MissionDependencies(ordered, ledger, resumeFrom, this.runWorker ? this.opts.authorizeRetry : undefined, plan.cycles, plan.recoveryPolicy) : undefined;
    const growth = !flow && plan.growthPolicy ? new MissionGrowth(plan, ledger, this.opts.evaluateGrowth, resumeFrom) : undefined;
    const scheduled = flow?.schedule(ledger) ?? (growth ? growth.schedule(dependencies!, !!this.runWorker) : dependencies?.schedule() ?? plan.cycles);
    for await (const cycle of scheduled) {
      const graph = plan.graph && cycle.graph ? {
        ...structuredClone(plan.graph),
        ...structuredClone(cycle.graph),
        schemaVersion: 'graph.flow.aiwg.io/v1' as const,
        nodeRunId: cycle.graph.nodeRunId ?? `${plan.graph.runId}:${cycle.graph.nodeId}`,
      } : undefined;
      // Resume: carry a previously-completed cycle forward, identical bookkeeping.
      const prior = flow ? flow.carried() : carried.get(cycle.id);
      if (prior) {
        ledger.cycles.push(prior);
        ledger.checkpoint.completed.push(cycle.id);
        ledger.totalCost += prior.cost;
        if (prior.executorId) ledger.activityLog.push(`cycle ${cycle.id} resumed (was complete on ${prior.runtime})`);
        continue;
      }

      const adapter = this.adapters.get(cycle.runtime);
      if (!adapter) {
        // No silent drop — record the unroutable cycle (vague-discretion / anti-laziness).
        const result: CycleResult = {
          cycleId: cycle.id,
          runtime: cycle.runtime,
          primitive: '(none)',
          routed: false,
          reason: `no stack adapter registered for runtime '${cycle.runtime}'`,
          cost: 0,
          ...(graph ? { graph } : {}),
        };
        ledger.cycles.push(result);
        annotateMissionFailure(result, this.opts.labelFailure);
        recordMissionFailure(ledger, result);
        ledger.checkpoint.failed.push(cycle.id);
        ledger.activityLog.push(`cycle ${cycle.id} UNROUTABLE — ${result.reason}`);
        continue;
      }

      const filter = {
        capabilities: [adapter.runtimeCapability, ...(cycle.requiredCapabilities ?? [])],
      };
      const routing = routeMission(pool, filter, cycle.longRunning ?? false);

      if (!routing.selected) {
        const result: CycleResult = {
          cycleId: cycle.id,
          runtime: cycle.runtime,
          primitive: adapter.primitive,
          routed: false,
          reason: `no connected executor advertises ${filter.capabilities.join(', ')}`,
          cost: 0,
          ...(graph ? { graph } : {}),
        };
        ledger.cycles.push(result);
        annotateMissionFailure(result, this.opts.labelFailure);
        recordMissionFailure(ledger, result);
        ledger.checkpoint.failed.push(cycle.id);
        ledger.activityLog.push(`cycle ${cycle.id} UNASSIGNED — ${result.reason}`);
        continue;
      }

      const executor = routing.selected.executor;
      const dispatched = dependencies?.retryEvidence.has(cycle.id) ? retryCycle(cycle, ledger) : cycle;
      const invocation = adapter.invoke(dispatched.prompt, graph);
      ledger.activityLog.push(
        `cycle ${cycle.id} → executor ${executor.name} (${executor.executorId}) on ${cycle.runtime}: ${invocation.describe}`,
      );

      if (!this.runWorker) {
        ledger.cycles.push({
          cycleId: cycle.id,
          runtime: cycle.runtime,
          primitive: adapter.primitive,
          executorId: executor.executorId,
          routed: true,
          reason: 'plan-only: worker not configured; execution pending',
          cost: 0,
          ...(graph ? { graph } : {}),
        });
        ledger.activityLog.push(`cycle ${cycle.id} PLANNED on ${cycle.runtime} — execution pending`);
        continue;
      }

      let output: string | undefined;
      let workerResult: CycleResult['workerResult'];
      let loop: MissionLoopResultV1 | undefined;
      let cost = 0;
      let reason = routing.selected.matchReason;
      try {
        const stepInputs = flow?.bind();
        let intent: EffectReceipt | undefined;
        let recovered = false;
        const effects = this.effectLedger;
        const reconcile = (id: string) => reconcileEffect(effects!, id, {
          verifiers: createVerifierRegistry([fileDigestVerifier({ root: effects!.projectDir })]),
          expected: { previousDigest: cycle.fileEffect!.previousDigest ?? null },
        });
        if (cycle.fileEffect) {
          if (!effects) throw new Error('file effect requires a host-configured effect ledger');
          const { target, payloadDigest, previousDigest } = cycle.fileEffect;
          intent = await recordIntent(effects, {
            kind: 'file.digest', target, payloadDigest,
            context: { missionId: plan.missionId, cycleId: cycle.id,
              ...(previousDigest === undefined ? {} : { previousDigest }) },
          });
          const recorded = await lookupEffect(effects, intent.effectId);
          if (recorded.tombstoned || recorded.records.some(record => record.phase === 'failed')) {
            throw new Error(`file effect ${intent.effectId} replay blocked: terminal outcome or tombstone`);
          }
          recovered = recorded.records.some(record => record.phase === 'completed');
          if (!recovered) {
            const checked = await reconcile(intent.effectId);
            if (checked.result.verification.result === 'unknown') {
              throw new Error(`file effect ${intent.effectId} replay blocked: ${checked.result.verification.reason}`);
            }
            recovered = checked.completed !== null;
          }
          if (recovered) reason = `file effect ${intent.effectId} completed; worker replay skipped`;
        }
        if (cycle.loop && recovered) throw new Error('MISSION_LOOP_EFFECT_RECOVERY: recovered effect has no verified loop result');
        if (flow && recovered) throw new Error('FLOW_INVALID_OUTPUT: recovered file effect has no typed output');
        if (!recovered) {
          const selected = await routeCycleWorker(dispatched, invocation, ledger.activityLog, this.opts.cwd);
          const retry = dependencies?.retryEvidence.get(cycle.id);
          const workerInvocation = retry ? { ...selected, retry } : selected;
          const bound = flow ? { ...workerInvocation, stepInputs } : workerInvocation;
          const ran = cycle.loop
            ? await runMissionLoop(dispatched, iteration => runRoutedWorker(bound, plan.missionId, () => this.runWorker!(structuredClone(dispatched), executor, { ...structuredClone(bound), loop: iteration }), this.opts.cwd, this.opts.observeOrchestratorContext), this.opts.verifyLoop && (async input => {
              await markLatestWorkerTelemetry(plan.missionId, cycle.id, this.opts.cwd);
              return this.opts.verifyLoop!(input);
            }))
            : await runRoutedWorker(bound, plan.missionId, () => this.runWorker!(dispatched, executor, bound), this.opts.cwd, this.opts.observeOrchestratorContext);
          loop = cycle.loop && 'loop' in ran ? ran.loop as MissionLoopResultV1 : undefined;
          output = ran.output;
          workerResult = ran.workerResult === undefined ? undefined : structuredClone(ran.workerResult);
          cost = ran.cost ?? 0;
          if (flow && workerResult && workerResult.execution.status !== 'completed') throw new Error('FLOW_STEP_FAILED: adapter execution is not completed');
          if (flow) { flow.accept(cycle, output, ran.nextStep); await markLatestWorkerTelemetry(plan.missionId, cycle.id, this.opts.cwd); }
          if (dependencies && workerResult?.execution.status === 'failed') throw new Error('adapter recorded worker failure');
          if (intent) {
            const checked = await reconcile(intent.effectId);
            if (!checked.completed) throw new Error(`file effect ${intent.effectId} completion unverified: ${checked.result.verification.reason}`);
          }
        }
      } catch (err) {
        const result: CycleResult = {
          cycleId: cycle.id,
          runtime: cycle.runtime,
          primitive: adapter.primitive,
          executorId: executor.executorId,
          routed: true,
          reason: `worker error: ${err instanceof Error ? err.message : String(err)}`,
          ...(flow || loop
            ? { output, ...(workerResult ? { workerResult } : {}) }
            : (plan.recoveryPolicy?.attemptHistory && workerResult ? { workerResult } : {})),
          cost: flow || loop ? cost : 0,
          ...(graph ? { graph } : {}),
          ...(loop ? { loop } : {}), ...(cycle.loop ? loopFailure(err) : {}),
        };
        ledger.cycles.push(result);
        if (cycle.loop) ledger.totalCost += result.cost;
        if (flow) { if (!cycle.loop) ledger.totalCost += cost; ledger.checkpoint.completed = ledger.checkpoint.completed.filter(id => id !== cycle.id); }
        annotateMissionFailure(result, this.opts.labelFailure);
        recordMissionFailure(ledger, result);
        ledger.checkpoint.failed.push(cycle.id);
        ledger.activityLog.push(`cycle ${cycle.id} FAILED on ${cycle.runtime} — ${result.reason}`);
        continue;
      }

      const result: CycleResult = {
        cycleId: cycle.id,
        runtime: cycle.runtime,
        primitive: adapter.primitive,
        executorId: executor.executorId,
        routed: true,
        reason,
        ...(loop ? { loop } : {}),
        output,
        ...(workerResult ? { workerResult } : {}),
        cost,
        ...(graph ? { graph } : {}),
      };
      completeMissionIdentity(plan, cycle, ledger, result);
      ledger.cycles.push(result);
      ledger.checkpoint.completed.push(cycle.id);
      ledger.totalCost += cost;
      ledger.activityLog.push(`cycle ${cycle.id} done on ${cycle.runtime} (cost ${cost})`);
    }

    // Planned cycles remain pending until a worker executes them.
    const accounted = new Set([...ledger.checkpoint.completed, ...ledger.checkpoint.failed]);
    ledger.checkpoint.pending = plan.cycles.map((c) => c.id).filter((id) => !accounted.has(id));

    // Cross-stack aggregation: distinct runtimes that actually ran a worker.
    ledger.runtimesUsed = [
      ...new Set(ledger.cycles.filter((c) => c.routed && accounted.has(c.cycleId)).map((c) => c.runtime)),
    ];

    // Best-output selection (REF-015) — conductor-side, across stacks.
    let best: MissionLedger['bestOutput'] | undefined;
    if (this.scoreOutput) {
      for (const c of ledger.cycles) {
        if (c.output === undefined) continue;
        const score = this.scoreOutput(c);
        if (!Number.isFinite(score)) {
          ledger.activityLog.push(`cycle ${c.cycleId} UNSCORED — scorer ${this.scorerId} returned a non-finite score`);
          continue;
        }
        if (!best || score > best.score) {
          best = { cycleId: c.cycleId, runtime: c.runtime, output: c.output, score };
        }
      }
    } else {
      ledger.activityLog.push('best-output unavailable: no scorer configured');
    }
    ledger.bestOutput = best;

    ledger.activityLog.push(
      `mission ${plan.missionId} end — completed ${ledger.checkpoint.completed.length}, ` +
        `failed ${ledger.checkpoint.failed.length}, runtimes [${ledger.runtimesUsed.join(', ')}], ` +
        `total cost ${ledger.totalCost}`,
    );

    if (this.runWorker) await completeConductorTelemetry(ledger, this.opts.cwd, this.opts.observeOrchestratorContext);
    return ledger;
  }
}
