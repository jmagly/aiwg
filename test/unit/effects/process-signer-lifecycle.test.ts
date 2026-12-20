// T07: cancellation and shutdown terminate descendants as well as the group leader.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { childTempEnv } from '../../helpers/child-temp-env.mjs';
import { processFixture } from './process-signer-helpers.js';
let fixture: ReturnType<typeof processFixture>;
beforeEach(() => { fixture = processFixture(); });
afterEach(() => {
  // Independent emergency cleanup also makes guard-removal failures safe to run.
  const pidFile = join(fixture.directory, 'leader.pid');
  if (existsSync(pidFile)) { try { process.kill(-Number(readFileSync(pidFile, 'utf8')), 'SIGKILL'); } catch { /* Already gone. */ } }
  fixture.cleanup();
});
async function until(check: () => boolean, deadline = Date.now() + 4000) {
  while (!check()) { if (Date.now() >= deadline) expect(Date.now(), 'process observation timeout').toBeLessThan(deadline); await new Promise(resolve => setTimeout(resolve, 20)); }
}
function running(pid: number) {
  try { return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
async function assertDead(deadline = Date.now() + 2000) {
  for (const name of ['leader.pid', 'grandchild.pid']) {
    const pid = Number(readFileSync(join(fixture.directory, name), 'utf8'));
    await until(() => !running(pid), deadline); expect(running(pid)).toBe(false);
  }
}
it.each(['timeout', 'abort', 'dispose', 'leader-exits'])(
  'reaps the signer and kills its stdout-holding grandchild on %s', async reason => {
    const signer = await fixture.provider(reason === 'leader-exits' ? reason : 'fork', { signTimeoutMs: reason === 'timeout' ? 500 : 5000 }).load();
    const abort = new AbortController();
    const signed = signer.sign(Buffer.from('cleanup'), { signal: abort.signal });
    const rejected = expect(signed).rejects.toThrow();
    try {
      await until(() => existsSync(join(fixture.directory, 'grandchild.pid')));
      if (reason === 'abort') abort.abort();
      if (reason === 'dispose') await signer.dispose();
      await rejected; await assertDead();
      expect(existsSync(join(fixture.directory, 'term-seen'))).toBe(true);
      expect(readFileSync(join(fixture.directory, 'term-seen'), 'utf8')).toBe('term');
    } finally { await signer.dispose(); }
  }, 15000);
it.each(['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT', 'exit'] as const)('kills the known process group when its source parent receives %s', async signal => {
  const config = join(fixture.directory, 'parent.json');
  writeFileSync(config, JSON.stringify({ provider: fixture.record('holder'), tool: fixture.tool }), { mode: 0o600 });
  const parent = spawn(process.execPath, ['--import', 'tsx', resolve('test/fixtures/effects/process-signer-parent.mjs'), resolve('src/effects/process-signer.ts'), config],
    { env: childTempEnv(), timeout: 10000, killSignal: 'SIGKILL', stdio: 'ignore' });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve =>
    parent.once('close', (code, signal) => resolve({ code, signal })));
  try {
    await until(() => existsSync(join(fixture.directory, 'grandchild.pid')));
    parent.kill(signal === 'exit' ? 'SIGUSR2' : signal);
    expect(await closed).toEqual(signal === 'exit' ? { code: 0, signal: null } : { code: null, signal });
    // The exit handler SIGKILLs the group synchronously; the fixture grandchild otherwise lives forever.
    // Measure from the parent's close: about 0.6 s idle, 1.2 s on one core, past 2 s on a loaded CI shard (#5084).
    const deadline = Date.now() + 10_000;
    await assertDead(deadline);
    expect(Date.now()).toBeLessThan(deadline);
  } finally { parent.kill('SIGKILL'); await closed; }
}, 15000);

it('kills the group but runs an embedding host\'s own SIGHUP handler exactly once', async () => {
  const config = join(fixture.directory, 'parent.json'), log = join(fixture.directory, 'host-handler.log');
  writeFileSync(config, JSON.stringify({ provider: fixture.record('holder'), tool: fixture.tool }), { mode: 0o600 });
  const parent = spawn(process.execPath, ['--import', 'tsx', resolve('test/fixtures/effects/process-signer-parent.mjs'), resolve('src/effects/process-signer.ts'), config, log],
    { env: childTempEnv(), timeout: 10000, killSignal: 'SIGKILL', stdio: 'ignore' });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve =>
    parent.once('close', (code, signal) => resolve({ code, signal })));
  try {
    await until(() => existsSync(join(fixture.directory, 'grandchild.pid')));
    const deadline = Date.now() + 2000;
    parent.kill('SIGHUP');
    await assertDead(deadline);
    // The host survives the signal (no default action re-raised); its pending sign was rejected.
    expect((await closed).signal).toBeNull();
    expect(readFileSync(log, 'utf8')).toBe('h');
  } finally { parent.kill('SIGKILL'); await closed; }
}, 15000);

it('kills a TERM-ignoring descendant detached from stdio after a successful sign', async () => {
  const signer = await fixture.provider('success-descendant').load();
  try { await expect(signer.sign(Buffer.from('success cleanup'))).resolves.toHaveLength(64); await assertDead(); }
  finally { await signer.dispose(); }
});
