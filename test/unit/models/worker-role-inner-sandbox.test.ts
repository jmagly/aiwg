// The inner sandbox exception is never part of a public worker command.
import { describe, expect, it } from 'vitest';
import { assertOperatorWorkerNativeArgv, WORKER_OPERATOR_APPROVAL } from '../../../src/models/worker-invocation-policy.js';
import { roleHookConfigArgs } from '../../../src/models/worker-role-vendors.mjs';
import { workerRoleBoundary, workerRoleRuntimeBinding } from '../../../src/models/worker-role-runtime.mjs';
const adapter: any = { provider: 'codex', invocation: { kind: 'process' }, qualification: { status: 'qualified', evidenceRef: WORKER_OPERATOR_APPROVAL } };
const selected = { model: 'fixture', effort: { value: 'high' } };
const permissions: any = { sandbox: 'workspace-write', approval: 'never', roleName: 'ops' };
const boundary = () => ({ executor: workerRoleRuntimeBinding().script.replace('worker-role-hook.mjs', 'worker-role-exec.mjs'),
  boundary: workerRoleBoundary(), roleName: 'ops', bundleDigest: 'sha256:' + 'a'.repeat(64) });
const hook = () => {
  const encoded = Buffer.from(JSON.stringify({ provider: 'codex' })).toString('base64');
  return roleHookConfigArgs('codex', JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command: `node hook '${encoded}' 'sha256:${'b'.repeat(64)}'` }] }] } }));
};
const argv = (sandbox = 'danger-full-access') => ['/fixture/codex', '--no-daemon', 'exec', '--ignore-user-config',
  ...hook(), '-m', 'fixture', '-s', sandbox, '-c', 'model_reasoning_effort="high"', '-c', 'approval_policy="never"',
  '-C', '/worker', '-o', '/worker/final', '--json', '-'];
describe('inside-only Codex sandbox argv validation', () => {
  it('requires a matching role, executor and boundary without changing role permission', () => {
    expect(() => assertOperatorWorkerNativeArgv(adapter, argv(), selected, permissions, boundary())).not.toThrow();
    expect(permissions.sandbox).toBe('workspace-write');
    expect(() => assertOperatorWorkerNativeArgv(adapter, argv(), selected, { ...permissions, roleName: undefined })).toThrow();
    expect(() => assertOperatorWorkerNativeArgv(adapter, argv(), selected, permissions)).toThrow();
    for (const change of [{ executor: '/wrong/worker-role-exec.mjs' }, { roleName: 'research' }, { bundleDigest: '' },
      { boundary: { ...workerRoleBoundary(), identity: 'wrong' } }]) {
      expect(() => assertOperatorWorkerNativeArgv(adapter, argv(), selected, permissions, { ...boundary(), ...change })).toThrow('signed role executor boundary');
    }
    expect(() => assertOperatorWorkerNativeArgv(adapter, argv(), selected, { ...permissions, sandbox: 'external' }, boundary())).toThrow();
    expect(() => assertOperatorWorkerNativeArgv({ ...adapter, provider: 'muse' }, argv(), selected, permissions, boundary())).toThrow();
    expect(() => assertOperatorWorkerNativeArgv(adapter, argv(), selected, { ...permissions, sandbox: 'read-only' }, boundary())).not.toThrow();
  });
  it('continues to reject tampered native controls and additional config overrides', () => {
    for (const changed of [argv('workspace-write'), [...argv(), '-s', 'danger-full-access'], [...argv(), '--full-auto'],
      [...argv(), '-c', 'sandbox_mode="danger-full-access"'], argv().filter(value => value !== '--ignore-user-config')]) {
      expect(() => assertOperatorWorkerNativeArgv(adapter, changed, selected, permissions, boundary())).toThrow();
    }
    expect(() => assertOperatorWorkerNativeArgv(adapter, argv('workspace-write').filter((_, i) => ![4,5,6].includes(i)), selected, { sandbox: 'workspace-write' })).not.toThrow();
  });
});
