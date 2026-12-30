import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
// Offline worker dispatch: real signed bundles, qualified synthetic enforcing boundary, no vendor process.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { signedRoleFixture } from '../../fixtures/role-bundle.js';
import { workerResolutionFixture } from '../../fixtures/worker-resolution.js';
import * as operations from '../../../src/policy/authorization-operations.js';
import { resolveWorkerInvocation, revalidateWorkerInvocationPlan, parseWorkerCommandArgs, prepareWorkerInvocation } from '../../../src/serve/worker-invocation.js';
import { checkWorkerAuthorization } from '../../../src/serve/worker-authorization.js';
import { exportAuthorizationBundle } from '../../../src/effects/authorization-bundle.js';
import { writeCheckpoint } from '../../../src/effects/checkpoint.js';
import { bundleFixture } from '../../fixtures/effects/build-bundle-fixtures.js';
import { validateWorkerLaunchAuthorization } from '../../../tools/ralph-external/lib/worker-authorization.mjs';
import { roleWorkerControls, roleWorkerPermissions } from '../../../src/roles/worker.js';
import { resolveRoleAction } from '../../../src/roles/action.js';
import { workerRoleControlMappings } from '../../../src/models/worker-role-controls.mjs';
import { ClaudeAdapter } from '../../../tools/ralph-external/lib/claude-adapter.mjs';
import { installAccountSigning } from '../../helpers/account-signing.js';
import { testKeySeedHex } from '../effects/helpers.js';
import { qualificationDigest } from '../../../src/models/qualification-digest.mjs';
const cleanups: Array<() => void> = [];
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); cleanups.splice(0).forEach(fn => fn()); });
async function setup() {
  installAccountSigning(testKeySeedHex('a'));
  const w = workerResolutionFixture();
  const f = await signedRoleFixture('research', w.request.now); cleanups.push(f.h.cleanup);
  vi.spyOn(operations, 'authorizationReadLedger').mockResolvedValue(f.ledger);
  const adapter = w.snapshot.registry.providers.codex.workerAdapter!;
  for (const control of roleWorkerControls) adapter.invocationProfiles!['fixture-shell'].controls[control] = {
    support: 'native', mapping: `fixture:${control}`, evidence: 'fixture:synthetic-only' };
  const boundary = { kind: 'os' as const, identity: 'fixture:boundary', digest: f.role.digest, controls: ['sandbox'] };
  w.snapshot.installations.codex.boundary = boundary;
  const received: any[] = [];
  const drivers = { codex: { qualification: { adapter, adapterId: adapter.id, cliVersion: '1.0.0', boundary },
    buildInvocation: async (input: any) => { received.push(input); return { argv: [process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(join(f.h.dir, 'started'))}, 'started')`], stdin: 'closed', envNames: [] }; } } };
  const file = join(f.h.dir, 'bundle.json'); await writeFile(file, JSON.stringify(f.bundle));
  const brief = join(f.h.dir, 'brief.md'); await writeFile(brief, '---\nallowedPaths: [docs/**]\nforbiddenPaths: [docs/private/**]\nscopePolicy: reject\n---\nRead docs.');
  const request = { role: 'coding', task: 'implementation', group: 'workers', workdir: f.h.dir, brief,
    final_output: join(f.h.dir, 'final.json'), roleBundle: file, ...f.assignment };
  return { ...f, w, adapter, drivers, request, received, file };
}
describe('verified roles at worker resolution and launch', () => {
  it('names the Codex individual-read-gate limitation in the public resolver refusal before constructing a worker', async () => {
    const f = await setup(); f.adapter.provider = 'codex';
    const plan = await resolveWorkerInvocation(f.w.snapshot, f.request, f.drivers as any, f.w.request.now);
    expect(plan.invocation).toBeUndefined(); expect(f.received).toEqual([]);
    expect(plan.diagnostics.at(-1)).toMatchObject({ code: 'OG_POLICY_RELAXATION', pointer: '/request/roleBundle',
      message: "Role 'research': Codex cannot enforce individual read gates with Bash; use a qualified file-tool worker" });
  });
  it.each([['codex', '0.163.0', 'tools'], ['claude', '2.1.337', 'paths'], ['muse', '1.4.28', 'tools']])(
    '%s native qualification refuses signed research before any worker is constructed', async (provider, version, missing) => {
      const f = await setup();
      Object.assign(f.adapter.invocationProfiles!['fixture-shell'].controls, workerRoleControlMappings(provider, version));
      const plan = await resolveWorkerInvocation(f.w.snapshot, f.request, f.drivers as any, f.w.request.now);
      expect(plan.invocation).toBeUndefined(); expect(f.received).toEqual([]);
      expect(plan.diagnostics.at(-1)?.message).toContain(`Role 'research': worker cannot enforce ${missing}`);
    });
  it('attaches research, narrows worker controls, and keeps tool/path refusals named', async () => {
    const f = await setup();
    const plan = await resolveWorkerInvocation(f.w.snapshot, f.request, f.drivers as any, f.w.request.now);
    expect(plan.invocation, JSON.stringify(plan.diagnostics)).toMatchObject({ readiness: 'launchable', accessRole: { name: 'research', digest: f.role.digest } });
    expect(f.received[0].permissions).toMatchObject({ sandbox: 'read-only', approval: 'never', roleName: 'research',
      allowTools: ['Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch'], denyTools: expect.arrayContaining(['Write', 'Edit', 'Bash']),
      briefAllowedPaths: ['docs/**'], auditLevel: 'minimal' });
    const scope = { allowedPaths: f.received[0].permissions.briefAllowedPaths, forbiddenPaths: f.received[0].permissions.forbiddenPaths };
    for (const action of [{ tool: 'Write', paths: ['docs/a'] }, { tool: 'Edit', paths: ['docs/a'] }, { tool: 'Read', paths: ['src/a'] }]) {
      expect(resolveRoleAction(f.role, { ...action, blastRadius: 'low' }, scope)).toMatchObject({ decision: 'deny', reason: expect.stringContaining("Role 'research'") });
    }
    expect(plan.invocation!.shellCommand).toContain('worker-shell-capture.mjs');
    const revalidated = await revalidateWorkerInvocationPlan(plan, f.w.snapshot, f.drivers as any, f.w.request.now);
    expect(revalidated.accessRole?.name).toBe('research');
  });
  it('renders a research Claude handoff with per-launch settings through the role unit boundary', async () => {
    const f = await setup(); f.adapter.provider = 'claude';
    // Synthetic enforcing-host evidence, as in Claude conformance. It exercises
    // rendering and never qualifies an actual installed vendor.
    const profile = f.adapter.invocationProfiles!['fixture-shell'];
    const evidence = { scopeDigest: f.role.digest, fixtureDigest: f.adapter.qualification.fixtureDigest!,
      verifiedAt: f.w.request.now, evidenceRef: 'fixture:synthetic-only' };
    profile.controls.sandbox = { support: 'external', mapping: 'fixture:host', evidence: 'fixture:host' };
    profile.installationQualification = evidence;
    f.w.snapshot.registry.providers.claude.workerAdapter = f.adapter;
    const discovery = f.w.snapshot.catalog.discovery!.instances!.codex;
    discovery.provider = 'claude'; for (const row of discovery.models) row.worker!.cliId = 'claude';
    f.w.snapshot.catalog.discovery!.instances = { claude: discovery };
    for (const member of f.w.snapshot.config.parallelism!.groups!.workers.members) member.cli = 'claude';
    const binding = f.w.snapshot.installations.codex;
    f.w.snapshot.installations = { claude: binding };
    const driver: any = f.drivers.codex;
    driver.qualification.installation = { executable: process.execPath, cwd: f.h.dir, workerWritableRoots: [f.h.dir],
      effectiveConfigDigest: f.role.digest, accountScope: 'synthetic', boundary: binding.boundary, evidence: { ...evidence, cases: {} } };
    driver.prepareWorkerInvocation = prepareWorkerInvocation;
    driver.buildInvocation = async (input: any) => {
      f.received.push(input);
      return { argv: [process.execPath, ...new ClaudeAdapter().buildWorkerArgs(input, null, input.permissions)], stdin: 'closed', envNames: [] };
    };
    const connections = ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'SYSTEMD_BUS_ADDRESS'];
    for (const name of connections) vi.stubEnv(name, `synthetic-${name}-'" $value\n`);
    const allowlist = [...profile.envAllowlist];
    const plan = await resolveWorkerInvocation(f.w.snapshot, f.request, { claude: driver }, f.w.request.now);
    expect(plan.invocation, JSON.stringify(plan)).toBeDefined();
    expect(plan.invocation!.argv).toContain('--settings');
    expect(plan.invocation!.argv).not.toContain('--safe-mode');
    expect(plan.invocation!.shellCommand).toContain('--execute-role');
    const command = plan.invocation!.shellCommand!;
    const guardEnv = command.slice(command.indexOf('env -i'), command.indexOf("'--execute-role'"));
    for (const name of connections) {
      const reference = `${name}="\${${name}-}"`;
      expect(guardEnv).toContain(reference);
      expect(command.split(reference)).toHaveLength(2);
      expect(command).not.toContain(process.env[name]);
    }
    // Execute the rendered guard environment with a local recorder. Expansion
    // must preserve whitespace/quotes and leave absent connection names unset.
    const prefix = guardEnv.slice(0, guardEnv.indexOf(`'${process.execPath}'`));
    const record = `${prefix} '${process.execPath}' -e 'process.stdout.write(JSON.stringify(process.env))'`;
    const run = promisify(execFile);
    const populated = JSON.parse((await run('/bin/sh', ['-c', record], {
      env: Object.fromEntries(connections.map(name => [name, process.env[name]])),
    })).stdout);
    for (const name of connections) expect(populated[name]).toBe(process.env[name]);
    const runtimeOnly = JSON.parse((await run('/bin/sh', ['-c', record], {
      env: { XDG_RUNTIME_DIR: '/synthetic/runtime' },
    })).stdout);
    expect(runtimeOnly.XDG_RUNTIME_DIR).toBe('/synthetic/runtime');
    expect(runtimeOnly).not.toHaveProperty('DBUS_SESSION_BUS_ADDRESS');
    expect(runtimeOnly).not.toHaveProperty('SYSTEMD_BUS_ADDRESS');
    const absent = JSON.parse((await run('/bin/sh', ['-c', record], { env: {} })).stdout);
    for (const name of connections) expect(absent).not.toHaveProperty(name);
    expect(plan.invocation!.envNames).toEqual([]);
    expect(profile.envAllowlist).toEqual(allowlist);
    // Saved JSON remains byte/digest stable even if the conductor connection changes.
    const savedPath = join(f.h.dir, 'saved-plan.json');
    await writeFile(savedPath, JSON.stringify(plan));
    const saved = JSON.parse(await readFile(savedPath, 'utf8'));
    for (const name of connections) vi.stubEnv(name, `changed-${name}`);
    const checked = await revalidateWorkerInvocationPlan(saved, f.w.snapshot, { claude: driver }, f.w.request.now);
    expect(checked.shellCommand).toBe(command);
    expect(qualificationDigest(checked)).toBe(qualificationDigest(saved.invocation));
    const settings = JSON.parse(await (await import('node:fs/promises')).readFile(f.received[0].roleHookSettingsPath, 'utf8'));
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toContain('worker-role-hook.mjs');
  });
  it('refuses tampering before building or starting any worker and on the shell launch boundary', async () => {
    const f = await setup();
    const plan = await resolveWorkerInvocation(f.w.snapshot, f.request, f.drivers as any, f.w.request.now);
    expect(plan.invocation).toBeDefined();
    await writeFile(f.file, JSON.stringify({ ...f.bundle, roleYaml: f.yaml + '# edit\n' }));
    await expect(checkWorkerAuthorization(plan.invocation!, plan.invocation!.authorization)).rejects.toThrow("Role 'research': bundle changed");
    // Run the exact shell handoff with a harmless local worker sentinel.
    await expect(promisify(execFile)('/bin/bash', ['-c', plan.invocation!.shellCommand!], {
      cwd: f.h.dir, env: { ...process.env, HOME: f.h.dir, XDG_CONFIG_HOME: join(f.h.dir, '.config') }, timeout: 20_000,
    })).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("Role 'research': bundle changed") });
    expect(existsSync(join(f.h.dir, 'started'))).toBe(false);
    f.received.splice(0);
    const blocked = await resolveWorkerInvocation(f.w.snapshot, f.request, f.drivers as any, f.w.request.now);
    expect(blocked.status).toBe('blocked'); expect(blocked.invocation).toBeUndefined(); expect(f.received).toEqual([]);
    expect(blocked.diagnostics.at(-1)?.message).toContain("Role 'research'");
    await expect(revalidateWorkerInvocationPlan(plan, f.w.snapshot, f.drivers as any, f.w.request.now)).rejects.toThrow();
  });
  it.each(roleWorkerControls)('fails closed on an unqualified %s control, naming research', async control => {
    const f = await setup(); delete f.adapter.invocationProfiles!['fixture-shell'].controls[control];
    const plan = await resolveWorkerInvocation(f.w.snapshot, f.request, f.drivers as any, f.w.request.now);
    expect(plan.invocation).toBeUndefined(); expect(f.received).toEqual([]);
    expect(plan.diagnostics.at(-1)?.message).toContain(`Role 'research': worker cannot enforce ${control}`);
  });
  it('refuses missing brief scope and preserves a stricter existing permission ceiling', async () => {
    const f = await setup(); await writeFile(f.request.brief, 'unscoped brief');
    const plan = await resolveWorkerInvocation(f.w.snapshot, f.request, f.drivers as any, f.w.request.now);
    expect(plan.diagnostics.at(-1)?.message).toContain("Role 'research': enforced brief allowedPaths");
    const permissions = roleWorkerPermissions(f.role, { sandbox: 'read-only', allowTools: ['Read'], denyTools: ['WebFetch'] },
      { allowedPaths: ['docs/**'], forbiddenPaths: [], runtimeExcludes: [], scopePolicy: 'reject' });
    expect(permissions.allowTools).toEqual(['Read']); expect(permissions.denyTools).toContain('WebFetch');
  });
  it('preserves worker approval and refuses to replace an external sandbox', async () => {
    const f = await setup();
    const scope = { allowedPaths: ['docs/**'], forbiddenPaths: [], runtimeExcludes: [], scopePolicy: 'reject' as const };
    expect(roleWorkerPermissions(f.role, { approval: 'on-request' }, scope)).toMatchObject({
      approval: 'on-request', sandbox: 'read-only',
    });
    expect(() => roleWorkerPermissions(f.role, { sandbox: 'external' }, scope))
      .toThrow("Role 'research': existing external sandbox cannot be replaced");
  });
  it('requires the proof to cover the exact role assignment at resolution and saved-plan revalidation', async () => {
    const f = await setup();
    await writeCheckpoint(f.ledger);
    const proof = await exportAuthorizationBundle(f.ledger, { grant: f.grant.grantId });
    const authorizationBundle = join(f.h.dir, 'proof.json'), authorizationTrustRoot = join(f.h.dir, 'root.json');
    await writeFile(authorizationBundle, JSON.stringify(proof));
    await writeFile(authorizationTrustRoot, JSON.stringify(proof.trustRoot));
    const request = { ...f.request, authorizationBundle, authorizationTrustRoot };
    const plan = await resolveWorkerInvocation(f.w.snapshot, request, f.drivers as any, f.w.request.now);
    expect(plan.invocation, JSON.stringify(plan.diagnostics)).toBeDefined();
    expect(plan.invocation!.authorization?.bundleDigest).toMatch(/^sha256:/);
    await expect(revalidateWorkerInvocationPlan(plan, f.w.snapshot, f.drivers as any, f.w.request.now)).resolves.toMatchObject({
      accessRole: { name: 'research' }, authorization: { bundlePath: authorizationBundle },
    });
    // A valid signed proof for another grant must never stand in for the role assignment.
    f.w.request.now = new Date(Date.parse(f.ledger.now()) + 2000).toISOString();
    const unrelated = (await bundleFixture('standard', f.ledger.now()));
    await writeFile(authorizationBundle, JSON.stringify(unrelated));
    await writeFile(authorizationTrustRoot, JSON.stringify(unrelated.trustRoot));
    const input = { ...request, cwd: f.h.dir, briefPath: request.brief, accessRole: plan.invocation!.accessRole };
    await expect(checkWorkerAuthorization(input, undefined, new Date(Date.parse(f.ledger.now()) + 2000).toISOString()))
      .rejects.toThrow("Role 'research': authorization bundle does not cover this role assignment");
    const blocked = await resolveWorkerInvocation(f.w.snapshot, request, f.drivers as any, f.w.request.now);
    expect(blocked.invocation).toBeUndefined();
    expect(blocked.diagnostics.at(-1)?.message).toContain("Role 'research': authorization bundle does not cover");
    await expect(revalidateWorkerInvocationPlan(plan, f.w.snapshot, f.drivers as any, f.w.request.now)).rejects.toThrow("Role 'research'");
    // One-shot launcher overrides use the same gate and retain the invocation's role binding.
    vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
    try {
      await expect(validateWorkerLaunchAuthorization({ authorizationBundle, authorizationTrustRoot },
        { ...plan.invocation, authorization: undefined }, f.w.request.now)).rejects.toThrow("Role 'research': authorization bundle does not cover");
    } finally { vi.unstubAllEnvs(); }
    // A changed assignment cannot borrow the original role's proof.
    await expect(checkWorkerAuthorization({ ...input, accessRole: { ...input.accessRole!, assignment: { ...f.assignment, agent: 'other' } } },
      undefined, new Date(Date.parse(f.ledger.now()) + 2000).toISOString())).rejects.toThrow("Role 'research'");
  });
  it('parses explicit role flags and rejects missing values without prompting', () => {
    const args = ['--role', 'coding', '--task', 'implementation', '--group', 'workers', '--workdir', '/worker', '--brief', '/brief', '--final-output', '/final'];
    expect(parseWorkerCommandArgs([...args, '--role-bundle', '/bundle', '--agent', 'a', '--repo', 'example/repo', '--environment', 'local'])).toMatchObject({ roleBundle: '/bundle', agent: 'a' });
    expect(() => parseWorkerCommandArgs([...args, '--role-bundle'])).toThrow('requires a value');
    expect(() => parseWorkerCommandArgs([...args, '--agent', 'a'])).toThrow('require --role-bundle');
  });
});
