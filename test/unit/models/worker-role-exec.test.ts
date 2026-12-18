// Exercise the host bootstrap and its script entry point with actual bwrap,
// pinned synthetic signatures and temporary HOME supplied by the test harness.
import { mkdir, writeFile, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountPaths } from '../../../src/effects/host-registry/files.mjs';
import { effectSession } from '../../../src/effects/host.js';
import { registerSourceSession } from '../../helpers/registered-source-signing.js';
import { testKeySeedHex } from '../effects/helpers.js';
import { signedRoleFixture } from '../../fixtures/role-bundle.js';
import { payloadDigest } from '../../../src/effects/identity.js';
import { emptyConfig } from '../../../src/config/aiwg-config.js';
import { workerRoleRuntimeBinding } from '../../../src/models/worker-role-runtime.mjs';
import { workerRoleExecCommand, launchRoleBwrap } from '../../../tools/ralph-external/lib/worker-role-exec.mjs';
import { ROLE_SOCKET_SOURCE, ROLE_SOCKET_TARGET } from '../../../tools/ralph-external/lib/worker-role-channel.mjs';
import { wrapBwrapVerification } from '../../../tools/ralph-external/lib/verification-bwrap.mjs';
import { roleSystemGrants } from '../../../tools/ralph-external/lib/worker-role-grants.mjs';
import { requireRoleIsolation } from '../../../tools/ralph-external/lib/worker-role-boundary.mjs';
const cleanup: Array<() => void> = [];
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const fn of cleanup.splice(0)) fn(); });
async function fixture(command = '/usr/bin/true') {
  const f = await signedRoleFixture('ops', new Date().toISOString(), undefined, true); cleanup.push(f.h.cleanup);
  const config = emptyConfig(); config.effects = { tenant: 'local', project: 'example/repo' };
  await writeFile(join(f.h.dir, '.aiwg/aiwg.config'), JSON.stringify(config));
  // Role launch reads the host-accepted pair, including after the entry-point module reset.
  vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
  const keyPath = join(accountPaths().account.homedir, 'role-exec', 'synthetic-ledger-key');
  await mkdir(dirname(keyPath), { recursive: true, mode: 0o700 });
  await writeFile(keyPath, testKeySeedHex('a'), { mode: 0o600 });
  await registerSourceSession(await effectSession(f.h.dir, 'custom'), keyPath, false);
  const bundlePath = join(f.h.dir, 'bundle.json'), briefPath = join(f.h.dir, 'brief.md');
  await writeFile(bundlePath, JSON.stringify(f.bundle)); await writeFile(briefPath, 'Offline');
  const runtime = workerRoleRuntimeBinding();
  const context = { permissions: { network: 'deny' }, cwd: f.h.dir, briefPath, briefDigest: payloadDigest('Offline'), runtimeDigest: runtime.digest, scriptDigest: runtime.scriptDigest,
    accessRole: { name: f.role.name, digest: f.role.digest, bundlePath, bundleDigest: payloadDigest(JSON.stringify(f.bundle)), assignment: f.assignment } };
  const argv = wrapBwrapVerification([command], { cwd: f.h.dir, home: homedir(), roleProfile: {
    grants: [...await roleSystemGrants(), { source: ROLE_SOCKET_SOURCE, target: ROLE_SOCKET_TARGET }],
    directories: [f.h.dir], environment: {}, denyNetwork: true } });
  const bytes = Buffer.from(argv.slice(1).join('\0') + '\0'), path = join(f.h.dir, 'args');
  await writeFile(path, bytes);
  return { context, path, bytes, args: [path, payloadDigest(bytes), Buffer.from(JSON.stringify(context)).toString('base64')] };
}
describe('role host bootstrap refusals', () => {
  it('refuses a missing launch context and reports a blocking host failure', async () => {
    let output = '';
    expect(await workerRoleExecCommand([], { write: (value: string) => { output += value; } })).toBe(1);
    expect(output).toContain('Role launch context required');
  });
  it('requires exactly the one named socket bind and never grants the placeholder without a host parent', async () => {
    const { bytes, path, args } = await fixture();
    expect(() => launchRoleBwrap(path, args[1])).toThrow('host required');
    await writeFile(path, bytes.toString().replace(ROLE_SOCKET_SOURCE, '/other'));
    expect(() => launchRoleBwrap(path, payloadDigest(bytes.toString().replace(ROLE_SOCKET_SOURCE, '/other')), undefined, '/host/socket')).toThrow('socket grant missing');
  });
});
let unavailable = '';
try { requireRoleIsolation('entry'); } catch (error) { unavailable = String(error); }
describe.skipIf(Boolean(unavailable))('real role host script', () => {
  it('runs the entry point, exits successfully, and cleans its socket', async () => {
    const { args, context } = await fixture();
    vi.stubEnv('TMPDIR', context.cwd);
    const before = (await readdir(tmpdir())).filter(name => name.startsWith('aiwg-role-host-'));
    const previous = process.argv, exitCode = process.exitCode;
    try {
      process.argv = [process.execPath, resolve('tools/ralph-external/lib/worker-role-exec.mjs'), ...args];
      vi.resetModules();
      await import('../../../tools/ralph-external/lib/worker-role-exec.mjs');
      expect(process.exitCode).toBe(0);
    } finally { process.argv = previous; process.exitCode = exitCode; }
    expect((await readdir(tmpdir())).filter(name => name.startsWith('aiwg-role-host-'))).toEqual(before);
  }, 30000);
  it('refuses a changed brief at actual start and preserves a bwrap child failure', async () => {
    const { args, context } = await fixture('/missing/role-vendor');
    expect(await workerRoleExecCommand(args)).not.toBe(0);
    await writeFile(args[0], (await fixture()).bytes);
    args[1] = payloadDigest(await (await import('node:fs/promises')).readFile(args[0]));
    await writeFile(context.briefPath, 'changed');
    let output = '';
    expect(await workerRoleExecCommand(args, { write: (value: string) => { output += value; } })).toBe(1);
    expect(output).toContain('brief changed before launch');
  }, 30000);
});
