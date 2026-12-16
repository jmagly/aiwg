import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { assertAccount } from '../../../../src/effects/host-registry/files.mjs';
import { withRegistryLock } from '../../../../src/effects/host-registry/store.mjs';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
let home: string, paths: ReturnType<typeof assertAccount>, restore: () => void;
const original = { ...runtime };
beforeEach(() => {
  home = fs.mkdtempSync(join(tmpdir(), 'registry-lock-'));
  restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  paths = assertAccount(); fs.mkdirSync(paths.security, { recursive: true, mode: 0o700 });
});
afterEach(() => { restore(); Object.assign(runtime, original); fs.rmSync(home, { recursive: true, force: true }); });
async function record() {
  let owner: any;
  await withRegistryLock(paths, () => { owner = JSON.parse(fs.readFileSync(paths.lock, 'utf8')); });
  return owner;
}
function write(owner: unknown) { fs.writeFileSync(paths.lock, JSON.stringify(owner), { mode: 0o600 }); }
describe('process-incarnation registry lock', () => {
  it('records pid, start time, boot ID and hostname, then removes the lock', async () => {
    expect(await record()).toMatchObject({ pid: process.pid, host: runtime.hostname(), startTime: expect.stringMatching(/^\d+$/), bootId: expect.stringMatching(/^[a-f0-9-]{36}$/) });
    expect(fs.existsSync(paths.lock)).toBe(false);
  });
  it('recovers a real child killed with SIGKILL while holding the lock', async () => {
    const script = `import {installHostRegistryUnitAccount} from ${JSON.stringify(new URL('../../../helpers/host-registry-account.mjs', import.meta.url).href)};
      import {assertAccount} from ${JSON.stringify(new URL('../../../../src/effects/host-registry/files.mjs', import.meta.url).href)};
      import {withRegistryLock} from ${JSON.stringify(new URL('../../../../src/effects/host-registry/store.mjs', import.meta.url).href)};
      installHostRegistryUnitAccount(${JSON.stringify(home)}, undefined, { allowTmpfs: true });
      await withRegistryLock(assertAccount(), async () => { console.log('locked'); await new Promise(() => setInterval(() => {}, 1000)); });`;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: {}, stdio: ['ignore', 'pipe', 'pipe'] });
    let errors = ''; child.stderr.on('data', chunk => { errors += chunk; });
    try {
      await Promise.race([
        once(child.stdout, 'data').then(([bytes]) => expect(String(bytes)).toContain('locked')),
        once(child, 'exit').then(() => { throw new Error(`Child exited before lock: ${errors}`); }),
      ]);
      expect(JSON.parse(fs.readFileSync(paths.lock, 'utf8')).pid).toBe(child.pid);
      const exited = once(child, 'exit'); child.kill('SIGKILL');
      expect(await exited).toEqual([null, 'SIGKILL']);
      let entered = false;
      await withRegistryLock(paths, () => { entered = true; expect(JSON.parse(fs.readFileSync(paths.lock, 'utf8')).pid).toBe(process.pid); });
      expect(entered).toBe(true); expect(fs.readdirSync(paths.security)).toEqual([]);
    } finally { if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited; } }
  });
  it.each(['startTime', 'bootId'])('recovers a reused PID with a different %s', async key => {
    const owner = await record(); owner[key] = key === 'startTime' ? '0' : '00000000-0000-0000-0000-000000000000'; write(owner);
    await withRegistryLock(paths, () => {}); expect(fs.existsSync(paths.lock)).toBe(false);
  });
  it('waits for a live owner and enters only after release', async () => {
    let release!: () => void;
    const first = withRegistryLock(paths, () => new Promise<void>(done => { release = done; }));
    let entered = false; const second = withRegistryLock(paths, () => { entered = true; });
    await new Promise(done => setTimeout(done, 60)); expect(entered).toBe(false);
    release(); await first; await second; expect(entered).toBe(true);
  });
  it('refuses a live owner on timeout and names its PID and lock file', async () => {
    const owner = await record(); write(owner);
    await expect(withRegistryLock(paths, () => {})).rejects.toThrow(`Lock file ${paths.lock}, pid ${owner.pid}`);
    expect(JSON.parse(fs.readFileSync(paths.lock, 'utf8'))).toEqual(owner);
  });
  it.each(['foreign-host', 'permission', 'start-unavailable', 'malformed', 'malformed-start', 'malformed-boot'])('refuses inconclusive %s without removing the lock', async kind => {
    const owner = await record();
    if (kind === 'foreign-host') owner.host = 'another-machine';
    if (kind === 'malformed-start') owner.startTime = 'unknown';
    if (kind === 'malformed-boot') owner.bootId = null;
    write(owner);
    if (kind === 'malformed') fs.writeFileSync(paths.lock, '{}');
    if (kind === 'permission') runtime.probeProcess = () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); };
    if (kind === 'start-unavailable') {
      const previous = runtime.fs;
      runtime.fs = { ...previous, readFileSync(path: string, ...args: any[]) {
        if (path === `/proc/${process.pid}/stat`) throw new Error('unavailable');
        return previous.readFileSync(path, ...args);
      } };
    }
    const before = fs.readFileSync(paths.lock);
    await expect(withRegistryLock(paths, () => {})).rejects.toThrow(`Lock file ${paths.lock}, pid ${kind === 'malformed' ? 'unknown' : owner.pid}`);
    expect(fs.readFileSync(paths.lock)).toEqual(before);
  });
  it('rereads the renamed file and preserves an unexpected replacement', async () => {
    const live = await record(), stale = { ...live, startTime: '0' }; write(stale);
    const previous = runtime.fs;
    runtime.fs = { ...previous, renameSync(from: string, to: string) {
      if (from === paths.lock) { fs.unlinkSync(from); write(live); }
      return previous.renameSync(from, to);
    } };
    await expect(withRegistryLock(paths, () => {})).rejects.toThrow('REGISTRY_LOCK_UNCERTAIN');
    expect(JSON.parse(fs.readFileSync(paths.lock, 'utf8'))).toEqual(live);
  });
  it('keeps a replacement when lock ownership is lost', async () => {
    await expect(withRegistryLock(paths, () => { fs.unlinkSync(paths.lock); write({ replacement: true }); })).rejects.toThrow('REGISTRY_LOCK_LOST');
    expect(JSON.parse(fs.readFileSync(paths.lock, 'utf8'))).toEqual({ replacement: true });
  });
  it('uses pinned ps lstart on macOS and refuses malformed output', async () => {
    runtime.platform = () => 'darwin';
    runtime.exec = (file: string, argv: string[], options: any) => {
      if (file === '/bin/ls') return 'drwx------ 1 fixture fixture 0 Dec 15 00:00 fixture\n';
      expect(file).toBe('/bin/ps'); expect(argv).toEqual(['-o', 'lstart=', '-p', String(process.pid)]);
      expect(options.env).toEqual({ LC_ALL: 'C' }); return 'Tue Dec 15 12:00:00 2026\n';
    };
    expect(await record()).toMatchObject({ startTime: 'Tue Dec 15 12:00:00 2026', bootId: null });
    runtime.exec = (file: string) => file === '/bin/ls' ? 'drwx------ 1 fixture fixture 0 Dec 15 00:00 fixture\n' : 'unknown';
    await expect(withRegistryLock(paths, () => {})).rejects.toThrow(`Lock file ${paths.lock}, pid ${process.pid}`);
  });
});
it('A2 recovers SIGKILL between exclusive link publication and candidate unlink', async () => {
  const owner = await record(); write({ ...owner, startTime: '0' });
  const candidate = `${paths.lock}.candidate-00000000-0000-4000-8000-000000000000`;
  fs.linkSync(paths.lock, candidate);
  expect(fs.statSync(paths.lock).nlink).toBe(2);
  await withRegistryLock(paths, () => {});
  expect(fs.existsSync(paths.lock)).toBe(false); expect(fs.existsSync(candidate)).toBe(false);
});
