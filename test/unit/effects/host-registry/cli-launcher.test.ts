// The test launcher isolates account authority without changing CLI process contracts.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { accountCliArgs, writeCliTestAccount } from '../../../helpers/cli-test-account.mjs';
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const bin = fileURLToPath(new URL('../../../../bin/aiwg.mjs', import.meta.url));
const probe = fileURLToPath(new URL('../../../fixtures/host-registry/cli-account-probe.mjs', import.meta.url));
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'cli-account-')); roots.push(root);
  return { root, file: writeCliTestAccount(root, '42'.repeat(32)) };
}
it('passes only the temporary context to source and built modules despite hostile environment hints', () => {
  const f = fixture();
  const result = spawnSync(process.execPath, accountCliArgs(f.file, ['literal-$()', 'argument with spaces'], probe), {
    encoding: 'utf8', timeout: 20_000,
    env: { ...process.env, AIWG_ACCOUNT_CONTEXT: '/forbidden-account.json', AIWG_HOST_REGISTRY_PATH: '/forbidden-registry.json' },
  });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ home: join(f.root, 'test-account'),
    registry: join(f.root, 'test-account/.config/aiwg/security/key-registry.json'), absent: null,
    args: ['literal-$()', 'argument with spaces'] });
});
it.each([{ args: ['--help'] }, { args: ['--version'] }, { args: ['effect', 'bogus'] }])('keeps the real CLI output and exit status for $args', ({ args }) => {
  const f = fixture();
  const options = { encoding: 'utf8' as const, timeout: 20_000,
    env: { ...process.env, AIWG_NO_UPDATE_CHECK: '1', AIWG_LOG_DISABLE: '1' } };
  const direct = spawnSync(process.execPath, [bin, ...args], { ...options, timeout: 20_000 });
  const launched = spawnSync(process.execPath, accountCliArgs(f.file, args), { ...options, timeout: 20_000 });
  expect(launched.error).toBeUndefined(); expect(direct.error).toBeUndefined();
  expect({ status: launched.status, signal: launched.signal, stdout: launched.stdout, stderr: launched.stderr })
    .toEqual({ status: direct.status, signal: direct.signal, stdout: direct.stdout, stderr: direct.stderr });
});
it('preserves fixture stdout/stderr and nonzero exit codes', () => {
  const f = fixture();
  const result = spawnSync(process.execPath, accountCliArgs(f.file, ['streams'], probe), { encoding: 'utf8', timeout: 20_000 });
  expect(result.status).toBe(17); expect(result.stdout).toBe('stdout bytes\n'); expect(result.stderr).toBe('stderr bytes\n');
});
it('leaves termination signals observable without an intermediate child', async () => {
  const f = fixture();
  const child = spawn(process.execPath, accountCliArgs(f.file, ['signal'], probe), { stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = once(child, 'close');
  try {
    await once(child.stdout!, 'data');
    child.kill('SIGTERM');
    expect(await closed).toEqual([null, 'SIGTERM']);
  } finally { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await closed; }
});
