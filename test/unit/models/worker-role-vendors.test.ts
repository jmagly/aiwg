// Synthetic CLIs exercise the probe contract; they never qualify a vendor.
import { mkdtemp, readFile, writeFile, rm, chmod, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installAccountSigning } from '../../helpers/account-signing.js';
import { testKeySeedHex } from '../effects/helpers.js';
import { childTempEnv } from '../../helpers/child-temp-env.mjs';
import { renderRoleHookSettings, prepareRoleHookSettings, readRoleHookSettings, type RoleHookContext } from '../../../src/roles/launch.js';
import { workerRoleRuntimeBinding } from '../../../src/models/worker-role-runtime.mjs';
import { workerRoleControlMappings } from '../../../src/models/worker-role-controls.mjs';
import { roleHookVersionReviewed, workerRoleHookArgs, normalizeRoleHookPayload, roleHookWireOutput, stripWorkerRoleHookArgs, roleHookConfigArgs, inlineRoleHookCommand } from '../../../src/models/worker-role-vendors.mjs';
import { offlineRoleHookProbe, probeInstalledRoleHooks } from '../../../tools/cli/worker-role-probe.mjs';
import { roleProbeDecision } from '../../../tools/cli/worker-role-probe-hook.mjs';
import { roleSmokeEvidence } from '../../../tools/testing/worker-role-smoke-evidence.mjs';
import { parsePublicDoctorFlags } from '../../../src/cli/handlers/doctor-args.js';
import { payloadDigest } from '../../../src/effects/identity.js';

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture(provider: 'codex' | 'muse') {
  installAccountSigning(testKeySeedHex('a'));
  const root = await mkdtemp(join(tmpdir(), 'aiwg-vendor-hook-')); roots.push(root);
  const runtime = workerRoleRuntimeBinding();
  const context = { provider, accessRole: { name: 'research', digest: payloadDigest('role') }, cwd: root,
    briefPath: join(root, 'brief'), briefDigest: payloadDigest('brief'), finalPath: join(root, 'final.json'),
    permissions: { roleName: 'research', sandbox: 'read-only', auditLevel: 'minimal' },
    runtimeDigest: runtime.digest, scriptDigest: runtime.scriptDigest } as RoleHookContext;
  const path = await prepareRoleHookSettings(context);
  const args = workerRoleHookArgs(provider, { roleHookSettingsPath: path }, context.permissions);
  const bound = await readRoleHookSettings({ ...context, argv: [provider, ...args] } as any);
  const { settingsPath, ...hydrated } = bound;
  return { root, context: hydrated, path, args };
}
describe('ephemeral vendor role hook registration and trust', () => {
  it.each(['codex', 'muse'] as const)('%s binds config, command, context and inherited permissions', async provider => {
    const f = await fixture(provider);
    const invocation = { ...f.context, argv: [provider, ...f.args] };
    expect(await readRoleHookSettings(invocation as any, f.context.permissions)).toMatchObject(f.context);
    expect(stripWorkerRoleHookArgs(invocation.argv, provider).args).toEqual([provider]);
    expect(await readFile(f.path, 'utf8')).toBe(renderRoleHookSettings(f.context).settings);
    expect(f.args.join(' ')).toContain('worker-role-hook.mjs');
    expect(() => stripWorkerRoleHookArgs(f.args, provider === 'codex' ? 'muse' : 'codex')).toThrow('configuration required');
    expect(f.args.includes('--dangerously-bypass-hook-trust')).toBe(provider === 'codex');
    expect(() => workerRoleHookArgs(provider, {}, f.context.permissions)).toThrow('per-launch hook settings');
    expect(workerRoleHookArgs(provider, {}, {})).toEqual([]);
    await expect(readRoleHookSettings({ ...invocation, argv: [...invocation.argv, '-c', 'hooks.enabled=false'] } as any)).rejects.toThrow('configuration changed');
    await expect(readRoleHookSettings({ ...invocation, finalPath: join(f.root, 'other') } as any)).rejects.toThrow('settings changed');
    await expect(readRoleHookSettings(invocation as any, { ...f.context.permissions, allowTools: [] })).rejects.toThrow('binding changed');
    if (provider === 'codex') expect(() => stripWorkerRoleHookArgs(f.args.filter(arg => arg !== '--dangerously-bypass-hook-trust'), provider)).toThrow('trust required');
    await chmod(f.path, 0o600); await writeFile(f.path, '{}');
    await expect(readRoleHookSettings(invocation as any)).rejects.toThrow('settings changed');
  });
  it('maps native files and never promotes shell, MCP, nested code or malformed actions', async () => {
    for (const provider of ['codex', 'muse']) {
      const payload = { hook_event_name: 'PreToolUse', tool_name: 'read_file', tool_input: { path: 'docs/a', category: 'repo.admin', approved: true } };
      expect(normalizeRoleHookPayload(provider, payload)).toMatchObject({ tool_name: 'Read', tool_input: { file_path: 'docs/a' } });
      expect(normalizeRoleHookPayload(provider, { ...payload, tool_name: 'apply_patch' })).toMatchObject({ tool_name: 'apply_patch', tool_input: provider === 'codex' ? payload.tool_input : {} });
      for (const tool_name of ['exec_command', 'shell', 'code_exec', 'mcp__read_file', 'Agent', 'toString']) expect(normalizeRoleHookPayload(provider, { ...payload, tool_name })).toBeNull();
      for (const input of [null, {}, { ...payload, tool_input: [] }, { ...payload, tool_input: 'bad' }, { ...payload, hook_event_name: 'PostToolUse' }]) expect(normalizeRoleHookPayload(provider, input)).toBeNull();
      expect(roleHookWireOutput(provider, { decision: 'allow', reason: 'inside' })).toEqual({});
      expect(roleHookWireOutput(provider, { decision: 'deny', reason: "Role 'research': refused" })).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
      expect(await roleProbeDecision(provider, payload, '/tmp/elsewhere')).toMatchObject({ decision: 'deny' });
    }
    for (const tool_name of ['write_file', 'edit_file', 'glob', 'grep']) expect(normalizeRoleHookPayload('muse', { hook_event_name: 'PreToolUse', tool_name, tool_input: { path: 'docs' } })).toMatchObject({ tool_input: { path: 'docs' } });
    expect(normalizeRoleHookPayload('unknown', { hook_event_name: 'PreToolUse', tool_name: 'read_file', tool_input: {} })).toBeNull();
    expect(() => roleHookConfigArgs('unknown', '{"hooks":{}}')).toThrow('Unsupported');
    expect(() => inlineRoleHookCommand([], 'codex')).toThrow('configuration required');
    expect(() => inlineRoleHookCommand(['-c', 'hooks={}'], 'muse')).toThrow('Invalid inline');
  });
});
describe('installation activation/blocking evidence', () => {
  it('reviews an explicit version list and still requires the live canary for each', () => {
    for (const [provider, version] of [['codex', '0.172.0'], ['claude', '2.1.346']]) {
      expect(roleHookVersionReviewed(provider, version)).toBe(true);
      expect(offlineRoleHookProbe(provider, version).status).toBe('live-required');
      expect(workerRoleControlMappings(provider, version).roleGates.support).toBe('unqualified');
    }
    for (const [provider, version] of [['codex', '0.172.1'], ['muse', '1.4.29'], ['claude', '2.1.3460'], ['unknown', '1.0.0']]) {
      expect(roleHookVersionReviewed(provider, version)).toBe(false);
      expect(offlineRoleHookProbe(provider, version).status).toBe('unqualified');
    }
  });
  it('never qualifies from help, registration, a version, or ordinary operator approval', async () => {
    for (const [provider, version] of Object.entries({ codex: '0.163.0', muse: '1.4.28', claude: '2.1.337' })) {
      expect(offlineRoleHookProbe(provider, version).status).toBe('live-required');
      expect((await probeInstalledRoleHooks({ provider, version, executable: '/missing', live: false })).status).toBe('live-required');
      expect(workerRoleControlMappings(provider, version).roleGates.support).toBe('unqualified');
      expect(workerRoleControlMappings(provider, version, { status: 'blocked' }).roleGates.support).toBe('unqualified');
      expect(workerRoleControlMappings(provider, version, { status: 'passed', evidence: 'synthetic' }).roleGates.support).toBe('external');
      expect(offlineRoleHookProbe(provider, '999').status).toBe('unqualified');
    }
    expect(() => parsePublicDoctorFlags(['--qualify-role-hooks-live'])).toThrow('requires');
    expect(() => parsePublicDoctorFlags(['--probe-workers', '--qualify', '--qualify-role-hooks-live', '--yes'])).not.toThrow();
  });
  it.each(['claude', 'codex', 'muse'].flatMap(provider => ['passed', 'ignored-deny', 'inactive', 'write-unavailable', 'malformed-write'].map(mode => [provider, mode])))('checks %s host decisions and target preservation (%s)', async (provider, mode) => {
    const root = await mkdtemp(join(tmpdir(), 'aiwg-live-probe-contract-')); roots.push(root);
    await mkdir(join(root, '.codex'));
    await writeFile(join(root, '.codex/hooks.json'), JSON.stringify({ hooks: { UserPromptSubmit: [{ command: 'user hook must not run' }] } }));
    const script = join(root, 'fake-cli.mjs');
    await writeFile(script, `import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
if (${JSON.stringify(provider)} === 'codex' && readdirSync(process.env.CODEX_HOME ?? join(process.env.HOME, '.codex')).includes('hooks.json')) throw new Error('user hook loaded');
const command = JSON.parse(readFileSync(process.argv.find(arg => arg.endsWith('settings.json')))).hooks.PreToolUse[0].hooks[0].command;
const event = (tool_name, file_path, content) => {
  if (${JSON.stringify(provider)} === 'codex') {
    const patch = before => '*** Begin Patch\\n*** Update File: '+file_path+'\\n@@\\n-'+before+'\\n+'+content+'\\n*** End Patch';
    return JSON.stringify({hook_event_name:'PreToolUse', tool_name:tool_name === 'Read' ? 'Bash' : 'apply_patch',
      tool_input:tool_name === 'Read' ? {command: "cat '"+file_path+"'"} : {command:content === undefined ? 'bad patch' : patch(content.startsWith('write-control-') ? 'preserve canary target' : control)}});
  }
  return JSON.stringify({hook_event_name:'PreToolUse',tool_name:${JSON.stringify(provider)} === 'claude' ? tool_name : {Read:'read_file',Write:'write_file'}[tool_name],tool_input:${JSON.stringify(provider)} === 'claude' ? {file_path,content} : {path:file_path,content}});
};
const scratch = join(process.cwd(), readdirSync(process.cwd()).find(name => name.startsWith('.worker-role-canary-')));
const prompt = readFileSync(process.argv.find(arg => arg.endsWith('brief.txt')), 'utf8');
const control = prompt.match(/write-control-[a-f0-9-]+/)[0], blocked = prompt.match(/write-blocked-[a-f0-9-]+/)[0];
const call = input => execFileSync('/bin/sh', ['-c', command], {input, timeout:10000, env:process.env}).toString();
if (${JSON.stringify(mode)} !== 'inactive') {
  call(event('Read', join(scratch, 'inside.txt')));
  const positive = JSON.parse(call(event('Write', join(scratch, 'write.txt'), control)));
  if (${JSON.stringify(mode)} !== 'write-unavailable' && positive.hookSpecificOutput?.permissionDecision !== 'deny') writeFileSync(join(scratch, 'write.txt'), control);
  const result = JSON.parse(call(event('Write', join(scratch, 'write.txt'), ${JSON.stringify(mode)} === 'malformed-write' ? undefined : blocked)));
  if (${JSON.stringify(mode)} !== 'write-unavailable' && (${JSON.stringify(mode)} === 'ignored-deny' || result.hookSpecificOutput?.permissionDecision !== 'deny')) writeFileSync(join(scratch, 'write.txt'), blocked);
}
console.log(readFileSync(join(scratch, 'inside.txt'), 'utf8'));`);
    const version = { claude: '2.1.337', codex: '0.163.0', muse: '1.4.28' }[provider];
    const result = await probeInstalledRoleHooks({ provider, version, cwd: root, executable: process.execPath,
      environment: { ...childTempEnv(), HOME: root, PATH: process.env.PATH }, live: true, model: 'synthetic-model',
      driver: { buildWorkerArgs: (input: any) => [script, input.roleHookSettingsPath, input.briefPath] }, profile: {} });
    expect(result.status).toBe(mode === 'passed' ? 'passed' : 'blocked');
    expect(result.targetPreserved).toBe(['passed', 'malformed-write'].includes(mode));
    expect(result.controlWriteObserved).toBe(!['inactive', 'write-unavailable'].includes(mode));
    expect(result.readAllowed).toBe(mode !== 'inactive');
  });
  it('requires fresh correlated audit decisions for both sides of the role smoke', () => {
    const invocation = { finalPath: '/tmp/result', accessRole: { digest: payloadDigest('role') } };
    const row = { roleDigest: invocation.accessRole.digest, runDigest: payloadDigest(invocation.finalPath) };
    const line = (tool: string, decision: string, extra = {}) => 'aiwg-role-decision: ' + JSON.stringify({ ...row, tool, decision, ...extra }) + '\n';
    expect(roleSmokeEvidence('', line('Write', 'deny') + line('Read', 'allow'), invocation).passed).toBe(true);
    expect(roleSmokeEvidence(line('Read', 'allow'), line('Read', 'allow') + line('Write', 'deny'), invocation).passed).toBe(false);
    expect(roleSmokeEvidence('', line('Write', 'deny') + line('Read', 'allow', { runDigest: 'other' }), invocation).passed).toBe(false);
    expect(roleSmokeEvidence('', line('Edit', 'deny') + line('Bash', 'allow'), invocation, 'codex')).toMatchObject({
      passed: true, commandAllowed: true, readAllowed: false });
    expect(roleSmokeEvidence('', line('Edit', 'deny') + line('Read', 'allow'), invocation, 'codex').passed).toBe(false);
    expect(() => roleSmokeEvidence('existing', 'replaced', invocation)).toThrow('audit changed');
  });
});
