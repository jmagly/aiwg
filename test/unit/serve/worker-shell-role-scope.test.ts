// Exercise rendered reserve payloads with real signed roles and content-addressed hooks.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { chmod, readFile, writeFile, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { signedRoleFixture } from '../../fixtures/role-bundle.js';
import { workerResolutionFixture } from '../../fixtures/worker-resolution.js';
import { gitFixture } from '../../fixtures/skills/bundle-repositories.js';
import { installAccountSigning } from '../../helpers/account-signing.js';
import { testKeySeedHex } from '../effects/helpers.js';
import { emptyConfig } from '../../../src/config/aiwg-config.js';
import { roleWorkerControls } from '../../../src/roles/worker.js';
import { workerRoleHookArgs } from '../../../src/models/worker-role-vendors.mjs';
import { qualificationDigest } from '../../../src/models/qualification-digest.mjs';
import { resolveWorkerInvocation, revalidateWorkerInvocationPlan, prepareWorkerInvocation } from '../../../src/serve/worker-invocation.js';
import { readRoleHookSettings } from '../../../src/roles/launch.js';
import { inspectWorkerScope } from '../../../src/serve/worker-scope.mjs';
import { reserveShellWorkerCapture } from '../../../tools/ralph-external/lib/worker-shell-capture.mjs';

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs();
  cleanups.splice(0).forEach(cleanup => cleanup());
});

async function fixture(provider: 'claude' | 'muse') {
  vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
  installAccountSigning(testKeySeedHex('a'));
  const w = workerResolutionFixture();
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(w.request.now!));
  const f = await signedRoleFixture('research', w.request.now, undefined, true);
  cleanups.push(f.h.cleanup);
  const cwd = await realpath(f.h.dir), config = emptyConfig();
  config.effects = { tenant: 'local', project: 'example/repo' };
  await writeFile(join(cwd, '.aiwg/aiwg.config'), JSON.stringify(config));
  gitFixture(cwd, { 'baseline.txt': 'synthetic baseline' });
  const brief = join(cwd, 'brief.md'), bundle = join(cwd, 'bundle.json');
  await writeFile(brief, '---\nallowedPaths: [docs/**]\nscopePolicy: reject\n---\nRead docs.');
  await writeFile(bundle, JSON.stringify(f.bundle));
  const adapter = w.snapshot.registry.providers.codex.workerAdapter!;
  adapter.provider = provider;
  const profile = adapter.invocationProfiles!['fixture-shell'];
  const evidence = { scopeDigest: f.role.digest, fixtureDigest: adapter.qualification.fixtureDigest!,
    verifiedAt: w.request.now!, evidenceRef: 'fixture:synthetic-only' };
  profile.controls.sandbox = { support: 'external', mapping: 'fixture:host', evidence: 'fixture:host' };
  profile.installationQualification = evidence;
  for (const control of roleWorkerControls) adapter.invocationProfiles!['fixture-shell'].controls[control] = {
    support: 'native', mapping: `fixture:${control}`, evidence: 'fixture:synthetic-only',
  };
  w.snapshot.registry.providers[provider].workerAdapter = adapter;
  const discovery = w.snapshot.catalog.discovery!.instances!.codex;
  discovery.provider = provider;
  for (const row of discovery.models) row.worker!.cliId = provider;
  w.snapshot.catalog.discovery!.instances = { [provider]: discovery };
  for (const member of w.snapshot.config.parallelism!.groups!.workers.members) member.cli = provider;
  const boundary = { kind: 'os' as const, identity: 'fixture:boundary', digest: f.role.digest, controls: ['sandbox'] };
  w.snapshot.installations = { [provider]: { ...w.snapshot.installations.codex, boundary } };
  const drivers = { [provider]: {
    qualification: { adapter, adapterId: adapter.id, cliVersion: '1.0.0', boundary,
      installation: { executable: process.execPath, cwd, workerWritableRoots: [cwd], effectiveConfigDigest: f.role.digest,
        accountScope: 'synthetic', boundary, evidence: { ...evidence, cases: {} } } },
    prepareWorkerInvocation,
    buildInvocation: async (input: any) => ({
      argv: [process.execPath, ...(provider === 'claude' ? ['--settings', input.roleHookSettingsPath]
        : workerRoleHookArgs(provider, input, input.permissions))], stdin: 'closed' as const, envNames: [],
    }),
  } };
  const request = { role: 'coding', task: 'implementation', group: 'workers', workdir: cwd, brief,
    final_output: join(cwd, 'final.json'), roleBundle: bundle, ...f.assignment };
  const plan = await resolveWorkerInvocation(w.snapshot, request, drivers, w.request.now);
  expect(plan.invocation, JSON.stringify({ diagnostics: plan.diagnostics, exclusions: plan.exclusions })).toBeDefined();
  // Let bash decode the exact rendered JSON argument; no hand-built reserve binding.
  const prefix = plan.invocation!.shellCommand!.split(' && ')[0];
  const guard = join(process.cwd(), 'tools/ralph-external/lib/worker-shell-capture.mjs');
  const recorder = prefix.replace(`'${guard}'`, `'-e' 'process.stdout.write(process.argv[1])'`);
  const binding = JSON.parse((await promisify(execFile)('/bin/bash', ['-c', recorder])).stdout);
  return { ...w, cwd, plan, drivers, binding };
}

describe('T-OG-09 rendered role shell scope reservation', () => {
  it.each(['claude', 'muse'] as const)('%s reserves before execution using the plan-bound hook settings', async provider => {
    const f = await fixture(provider);
    const savedPath = join(f.cwd, 'saved-plan.json');
    await writeFile(savedPath, JSON.stringify(f.plan));
    const saved = JSON.parse(await readFile(savedPath, 'utf8'));
    const checked = await revalidateWorkerInvocationPlan(saved, f.snapshot, f.drivers, f.request.now);
    expect(checked.shellCommand).toBe(saved.invocation.shellCommand);
    expect(qualificationDigest(checked)).toBe(qualificationDigest(saved.invocation));
    const changedCommand = structuredClone(saved);
    changedCommand.invocation.shellCommand += ' changed';
    await expect(revalidateWorkerInvocationPlan(changedCommand, f.snapshot, f.drivers, f.request.now))
      .rejects.toThrow(/Saved invocation differs/);
    await reserveShellWorkerCapture(f.binding);
    const context = await readRoleHookSettings(checked);
    for (const key of ['argv', 'finalPath', 'envNames'] as const) expect(f.binding.invocation[key]).toEqual(checked[key]);
    const key = createHash('sha256').update(JSON.stringify(['coding', 'implementation', f.cwd])).digest('hex');
    const record = JSON.parse(await readFile(join(f.cwd, `.shell-${key}`, 'invocation.json'), 'utf8'));
    expect(record.scope.runtimeFiles).toContain(relative(f.cwd, context.settingsPath));
    expect(record.scope.hostRecordFile).toBe(`${checked.finalPath}.scope-records.jsonl`);
    expect(record.scope.hostReceiptRoots.length).toBeGreaterThan(0);
    expect(inspectWorkerScope(record.scope, f.cwd)).toMatchObject({ acceptableForIntegration: true, scopeViolations: [] });
    await writeFile(join(f.cwd, 'worker-outside.txt'), 'outside');
    expect(inspectWorkerScope(record.scope, f.cwd)).toMatchObject({ acceptableForIntegration: false,
      scopeViolations: [{ path: 'worker-outside.txt', reason: 'outside-allowed-paths' }] });
  });

  it.each(['claude', 'muse'] as const)('%s refuses hook bindings changed after rendering', async provider => {
    const f = await fixture(provider);
    const changed = structuredClone(f.plan);
    changed.invocation!.argv!.push('--safe-mode');
    await expect(revalidateWorkerInvocationPlan(changed, f.snapshot, f.drivers, f.request.now)).rejects.toThrow(/Saved invocation differs/);
    for (const changes of [{ argv: [...f.binding.invocation.argv, '--safe-mode'] },
      { envNames: ['CLAUDE_CODE_SAFE_MODE'] }]) {
      await expect(reserveShellWorkerCapture({ ...f.binding, invocation: { ...f.binding.invocation, ...changes } }))
        .rejects.toThrow(/active per-launch hook settings required/);
    }
    await expect(reserveShellWorkerCapture({ ...f.binding,
      invocation: { ...f.binding.invocation, finalPath: join(f.cwd, 'other-final.json') } })).rejects.toThrow(/final path differs/);
    const context = await readRoleHookSettings(f.plan.invocation!);
    await chmod(context.settingsPath, 0o600); await writeFile(context.settingsPath, '{}');
    await expect(reserveShellWorkerCapture(f.binding)).rejects.toThrow(/settings changed/);
    await expect(readFile(`${f.binding.paths.final}.launch-owner`)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
