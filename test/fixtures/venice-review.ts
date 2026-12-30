// Synthetic installation only. Resolve and render through the production pipeline.
import { readFileSync } from 'node:fs';
import { workerResolutionFixture } from './worker-resolution.js';
import { DEFAULT_WORKER_SELECTION, mergeWorkerSelection } from '../../src/models/provider-policy.js';
import { prepareWorkerInvocation, type WorkerInvocationDriver } from '../../src/serve/worker-invocation.js';

export const kimi = 'venice/obliteratus-kimi-k3-1-pro';
export const flash = 'venice/deepseek-v4-1-flash-1214-unrestricted';
export const example = JSON.parse(readFileSync('agentic/code/providers/pi/venice-review.example.json', 'utf8'));

export function fixture(taskClass = 'judge') {
  const { snapshot, request } = workerResolutionFixture();
  const merged = mergeWorkerSelection([
    { authority: 'builtin', source: 'builtin', digest: 'builtin', policy: DEFAULT_WORKER_SELECTION },
    { authority: 'project', source: 'example', digest: 'example', policy: example.defaults.workerSelection },
  ]);
  if (merged.diagnostics.length) throw new Error(JSON.stringify(merged.diagnostics));
  snapshot.models.defaults.workerSelection = merged.policy;
  snapshot.models.projectDataClasses = Object.keys(example.defaults.workerSelection.dataClasses);
  Object.assign(snapshot.config.parallelism!.groups!, structuredClone(example.parallelism.groups));
  for (const member of snapshot.config.parallelism!.groups!.workers.members!) member.roles = ['reasoning'];
  const group = snapshot.config.parallelism!.groups!['venice-review'];
  const adapter = structuredClone(snapshot.registry.providers.codex!.workerAdapter!);
  adapter.provider = 'pi';
  adapter.capabilities.sandboxModes = ['external'];
  snapshot.registry.providers.pi!.workerAdapter = adapter;
  const digest = snapshot.modelDigests.builtinModelsDigest;
  adapter.invocationProfiles!['fixture-shell'].installationQualification = { scopeDigest: digest, fixtureDigest: digest,
    verifiedAt: request.now, evidenceRef: 'fixture:synthetic-only' };
  snapshot.installations.pi = { ...snapshot.installations.codex, boundary: {
    kind: 'os', identity: 'fixture', digest, controls: ['sandbox'] } };
  const instances = snapshot.catalog.discovery!.instances!;
  const rows = structuredClone(instances.codex.models);
  instances.pi = { ...instances.codex, provider: 'pi', models: rows };
  for (const [index, row] of rows.entries()) {
    row.id = row.apiModelId = [kimi, flash][index];
    row.llmProvider = 'venice';
    row.worker!.cliId = 'pi';
    row.worker!.contextTokens = 100000; // allow a complete offline calibration packet
    row.worker!.family = ['kimi', 'deepseek'][index];
    row.worker!.dataUse = { processing: 'remote', productImprovement: false, retentionDays: null };
    row.worker!.pricing.costClass = 'unknown';
  }
  request.group = 'venice-review';
  request.dataClass = 'review-approved';
  request.taskClass = taskClass;
  return { request, snapshot, rows, group, policy: merged.policy };
}

export function reviewDriver({ snapshot }: ReturnType<typeof fixture>, exitCode = 0): WorkerInvocationDriver {
  const adapter = snapshot.registry.providers.pi!.workerAdapter!;
  const boundary = snapshot.installations.pi.boundary!;
  const evidence = adapter.invocationProfiles!['fixture-shell'].installationQualification!;
  const text = JSON.stringify({ label: 'CANNOT_ASSESS', evidence: [], rationale: 'Synthetic missing evidence',
    critical_flags: [], secondary_flags: [], confidence: null });
  const events = [{ type: 'agent_end', messages: [{ role: 'assistant', text }] }, { type: 'agent_settled' }];
  return {
    qualification: { adapter, adapterId: adapter.id, cliVersion: '1.0.0', boundary,
      installation: { executable: process.execPath, cwd: process.cwd(), workerWritableRoots: [],
        accountScope: 'synthetic', boundary, effectiveConfigDigest: evidence.scopeDigest, evidence: { ...evidence, cases: {} } } },
    prepareWorkerInvocation,
    buildInvocation: async () => ({ stdin: 'closed', envNames: [],
      argv: [process.execPath, '-e', 'console.log(' + JSON.stringify(events.map(e => JSON.stringify(e)).join('\n')) + ');process.exitCode=' + exitCode] }),
  };
}
