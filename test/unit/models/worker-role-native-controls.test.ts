// Offline renderer mechanics only. These tests do not qualify action gates or
// make a role launchable on a real vendor. Launch refusal is tested separately.
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { renderRoleHookSettings } from '../../../src/roles/launch.js';
import { workerRoleRuntimeBinding } from '../../../src/models/worker-role-runtime.mjs';
import { roleHookConfigArgs } from '../../../src/models/worker-role-vendors.mjs';
import { compileAccessRole } from '../../../src/roles/compile.js';
import { roleWorkerPermissions, assertWorkerRoleControls } from '../../../src/roles/worker.js';
import { resolveRoleAction } from '../../../src/roles/action.js';
import { workerRoleControlMappings, claudeWorkerFileTools } from '../../../src/models/worker-role-controls.mjs';
import { qualificationDigest } from '../../../src/models/qualification-digest.mjs';
import { loadProviderModelCapabilities, assertOperatorWorkerNativeArgv, WORKER_OPERATOR_APPROVAL } from '../../../src/models/provider-policy.js';
import { CodexAdapter } from '../../../tools/ralph-external/lib/codex-adapter.mjs';
import { ClaudeAdapter } from '../../../tools/ralph-external/lib/claude-adapter.mjs';
import { MuseAdapter } from '../../../tools/ralph-external/lib/muse-adapter.mjs';

// Unit argv assertions exercise the edited source helper. Installed-package
// conformance separately verifies the copied dist implementation and its digest.
vi.mock('../../../tools/_resolve-impl.mjs', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../tools/_resolve-impl.mjs')>();
  return { ...actual, importImpl: (caller: string, name: string) => name === 'models/worker-role-controls.mjs'
    ? import('../../../src/models/worker-role-controls.mjs') : actual.importImpl(caller, name) };
});

const versions = { codex: '0.163.0', claude: '2.1.337', muse: '1.4.28' };
const registry = loadProviderModelCapabilities();
const scope = { allowedPaths: ['docs/**'], forbiddenPaths: ['docs/private/**'], runtimeExcludes: [], scopePolicy: 'reject' as const };
function role(name: string) {
  const yaml = readFileSync(`agentic/code/frameworks/ops-complete/templates/roles/${name === 'coding' ? 'ops' : name}.yaml`, 'utf8');
  return compileAccessRole(name === 'coding' ? yaml.replace('name: ops', 'name: coding') + '  restrictions:\n    allowed_paths: [src]\n' : yaml);
}
function metadata(provider: keyof typeof versions) {
  const source = registry.providers[provider];
  const adapter = structuredClone(source.workerAdapter ?? source.workerHealthAdapter!);
  Object.assign(adapter.invocationProfiles!['direct-shell'].controls, workerRoleControlMappings(provider, versions[provider]));
  return adapter;
}
const temp = mkdtempSync(join(tmpdir(), 'aiwg-role-argv-'));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
function vendorSettings(provider: 'codex' | 'muse') {
  const runtime = workerRoleRuntimeBinding();
  const rendered = renderRoleHookSettings({ provider, accessRole: { name: 'research' }, finalPath: join(temp, provider),
    runtimeDigest: runtime.digest, scriptDigest: runtime.scriptDigest } as any);
  writeFileSync(rendered.path, rendered.settings);
  return { roleHookSettingsPath: rendered.path, args: roleHookConfigArgs(provider, rendered.settings) };
}
const input = { selected: { model: 'synthetic-model', effort: { value: 'medium' } }, cwd: '/var/tmp/f4932v/tree',
  brief: 'Read the brief.', briefPath: '/var/tmp/f4932v/brief.md', finalPath: '/var/tmp/f4932v/tree/result.json',
  health: { maxSteps: 3 }, cliVersion: versions.codex, roleHookSettingsPath: '/var/tmp/f4932v/tree/role-settings.json' };

describe('help-evidenced native role projections', () => {
  for (const name of ['research', 'coding', 'ops']) {
    const compiled = role(name);
    const brief = name === 'coding' ? { ...scope, allowedPaths: ['src/**'], forbiddenPaths: [] } : scope;
    const permissions = roleWorkerPermissions(compiled, { network: 'deny' }, brief);
    it(`renders exact Codex ${name} sandbox, workspace, approval and network flags`, () => {
      const adapter = metadata('codex');
      adapter.qualification = { status: 'qualified', evidenceRef: WORKER_OPERATOR_APPROVAL };
      const settings = vendorSettings('codex');
      const argv = new CodexAdapter().buildWorkerArgs({ ...input, ...settings }, null, permissions);
      expect(argv).toEqual(['--no-daemon', 'exec', '--ignore-user-config', ...settings.args, '-m', 'synthetic-model',
        '-c', 'model_reasoning_effort="medium"', '-s', name === 'research' ? 'read-only' : 'workspace-write',
        '-c', 'sandbox_workspace_write.network_access=false', '-C', input.cwd,
        '-c', 'approval_policy="never"', '--skip-git-repo-check', '-o', input.finalPath + '.last-message', '--json', '-']);
      expect(() => assertOperatorWorkerNativeArgv(adapter, ['codex', ...argv], input.selected, permissions)).not.toThrow();
      const missing = argv.filter(token => token !== 'sandbox_workspace_write.network_access=false');
      expect(() => assertOperatorWorkerNativeArgv(adapter, ['codex', ...missing], input.selected, permissions)).toThrow('deny-network');
      const widened = argv.map(token => token === 'sandbox_workspace_write.network_access=false' ? 'sandbox_workspace_write.network_access=true' : token);
      expect(() => assertOperatorWorkerNativeArgv(adapter, ['codex', ...widened], input.selected, permissions)).toThrow('deny-network');
      expect(() => assertOperatorWorkerNativeArgv(adapter, ['codex', ...argv, '-c', 'sandbox_workspace_write.network_access=true'], input.selected, permissions)).toThrow('deny-network');
    });
    it(`renders exact Claude ${name} file-tool filters and non-prompting permissions`, () => {
      const fileTools = name === 'research' ? 'Read,Glob,Grep' : 'Read,Glob,Grep,Edit,Write';
      const denied = name === 'research' ? 'Agent,Task,Bash,PowerShell,REPL,WebFetch,Write,Edit,MultiEdit' : 'Agent,Task,Bash,PowerShell,REPL,WebFetch';
      expect(new ClaudeAdapter().buildWorkerArgs(input, null, permissions)).toEqual([
        '--print', '--input-format', 'text', '--output-format', 'stream-json', '--verbose',
        '--model', 'synthetic-model', '--effort', 'medium', '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
        '--restricted', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
        '--tools', fileTools, '--allowedTools', fileTools, '--disallowedTools', denied,
        '--disable-slash-commands', '--no-chrome', '--no-session-persistence', '--settings', input.roleHookSettingsPath]);
    });
    it(`renders exact Muse ${name} coarse controls without disabling the sandbox`, () => {
      const adapter = metadata('muse');
      adapter.qualification = { status: 'qualified', evidenceRef: WORKER_OPERATOR_APPROVAL };
      const settings = vendorSettings('muse');
      const argv = new MuseAdapter().buildWorkerArgs({ ...input, ...settings }, adapter.invocationProfiles!['direct-shell'], permissions);
      expect(() => assertOperatorWorkerNativeArgv(adapter, ['muse', ...argv], input.selected, permissions)).not.toThrow();
      expect(() => assertOperatorWorkerNativeArgv(adapter, ['muse', ...argv.filter(arg => arg !== '--preset')], input.selected, permissions)).toThrow('--preset');
      expect(argv).toEqual([
        'exec', '--json', '--provider', 'meta', '--model', 'synthetic-model', '--reasoning-effort', 'medium',
        '--preset', 'native-basic', ...settings.args, '--workspace', input.cwd, '--trust-workspace', '--approval-mode', 'never', '--approval-judge', 'off',
        '--max-model-steps', '3', '--prompt-file', input.briefPath,
        ...(name === 'research' ? ['--disable-write', '--disable-shell'] : [])]);
    });
  }
  it('Claude tools remain a conjunctive ceiling, including empty allow and explicit deny', () => {
    expect(claudeWorkerFileTools('workspace-write', { allowTools: ['Read', 'Write', 'Bash'], denyTools: ['Write'] })).toBe('Read');
    expect(claudeWorkerFileTools('read-only', { allowTools: ['Write', 'Bash'] })).toBe('');
    expect(claudeWorkerFileTools('workspace-write', { allowTools: [] })).toBe('');
    const inherited = new ClaudeAdapter().buildWorkerArgs(input, null, { allowTools: ['Read'] });
    expect(inherited[inherited.indexOf('--tools') + 1]).toBe('Read');
    expect(inherited[inherited.indexOf('--disallowedTools') + 1]).toBe('Agent,Task,Bash,PowerShell,REPL,WebFetch');
    expect(() => new ClaudeAdapter().buildWorkerArgs(input, null, { denyTools: ['Read(/secret)'] })).toThrow('Invalid Claude');
  });
  it('Codex preserves external-boundary routes, rejects Nix network widening and duplicate overrides', () => {
    const adapter = metadata('codex');
    adapter.qualification = { status: 'qualified', evidenceRef: WORKER_OPERATOR_APPROVAL };
    const external = new CodexAdapter().buildWorkerArgs(input, null, { sandbox: 'external', network: 'deny' });
    expect(external).not.toContain('sandbox_workspace_write.network_access=false');
    expect(() => assertOperatorWorkerNativeArgv(adapter, ['codex', ...external], input.selected, { sandbox: 'external', network: 'deny' })).not.toThrow();
    expect(() => new CodexAdapter().buildWorkerArgs({ ...input, codexSandbox: { nixDaemonSocket: true } }, null, { network: 'deny' })).toThrow('Nix proxy');
    const permissions = { sandbox: 'workspace-write' as const, network: 'deny' as const };
    const argv = ['codex', ...new CodexAdapter().buildWorkerArgs(input, null, permissions)];
    expect(() => assertOperatorWorkerNativeArgv(adapter, [...argv, '-c', 'sandbox_workspace_write.network_access=false'], input.selected, permissions)).toThrow('ambiguous');
    expect(() => assertOperatorWorkerNativeArgv(adapter, [...argv, '-c'], input.selected, permissions)).toThrow('overridden');
  });
  it('Codex binds additional writable roots through its existing installed sandbox renderer', () => {
    const argv = new CodexAdapter().buildWorkerArgs({ ...input,
      codexSandbox: { extraWritableRoots: ['/var/tmp/f4932v/cache'] } }, null, { sandbox: 'workspace-write' });
    expect(argv.slice(argv.indexOf('-s'), argv.indexOf('-C'))).toEqual([
      '-s', 'workspace-write', '--add-dir', '/var/tmp/f4932v/cache']);
    expect(() => new CodexAdapter().buildWorkerArgs({ ...input,
      codexSandbox: { extraWritableRoots: ['/var/tmp/f4932v/cache'] } }, null, { sandbox: 'read-only' })).toThrow('workspace-write');
  });
  it.each(Object.keys(versions) as Array<keyof typeof versions>)('%s refuses unenforceable research tools and paths, with its name', provider => {
    const compiled = role('research');
    const adapter = metadata(provider);
    const driver: any = { qualification: { adapter } };
    expect(() => assertWorkerRoleControls(compiled, driver, 'direct-shell')).toThrow(`Role 'research': worker cannot enforce ${provider === 'claude' ? 'paths' : 'tools'}`);
    for (const action of [{ tool: 'Write', paths: ['docs/a'] }, { tool: 'Edit', paths: ['docs/a'] }, { tool: 'Read', paths: ['src/a'] }]) {
      expect(resolveRoleAction(compiled, { ...action, blastRadius: 'low' }, scope)).toMatchObject({ decision: 'deny', reason: expect.stringContaining("Role 'research'") });
    }
    // Even a fabricated tool/path capability cannot erase the missing HITL gate.
    for (const name of ['tools', 'paths']) adapter.invocationProfiles!['direct-shell'].controls[name] = { support: 'native', mapping: 'synthetic', evidence: 'synthetic' };
    expect(() => assertWorkerRoleControls(compiled, driver, 'direct-shell')).toThrow('per-action authorization/HITL callback');
  });
  it.each(Object.keys(versions) as Array<keyof typeof versions>)('%s records version-scoped mappings in digest-bound profile metadata', provider => {
    const current = workerRoleControlMappings(provider, versions[provider]);
    expect(current.nativeApproval.support).toBe('native');
    expect(current.nativeApproval.evidence).toContain(versions[provider]);
    expect(workerRoleControlMappings(provider, '999.0.0').nativeApproval.support).toBe('unqualified');
    const adapter = metadata(provider), before = qualificationDigest(adapter);
    adapter.invocationProfiles!['direct-shell'].controls.nativeApproval.mapping += ' changed';
    expect(qualificationDigest(adapter)).not.toBe(before);
    const next = workerRoleControlMappings(provider, versions[provider]);
    expect(next).toEqual(current); // Callers cannot mutate the shared mapping table.
  });
  it('does not invent mappings for an unknown vendor', () => expect(workerRoleControlMappings('unknown', '1.0.0')).toEqual({}));
  it('does not qualify Muse restricted networking as deny-all egress', () => {
    expect(workerRoleControlMappings('muse', versions.muse).nativeNetwork).toMatchObject({
      support: 'unqualified', mapping: expect.stringContaining('not qualified as deny-all egress') });
  });
});
