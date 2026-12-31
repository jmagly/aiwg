import { readPrebuiltExport } from '../../../src/artifacts/fortemi-core-compact.js';
import * as fs from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { getEventListeners } from 'node:events';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import path from 'node:path';

import { acquireDirectoryLock, DirectoryLockContentionError } from '../../../src/artifacts/prebuilt-build-lock.js';

vi.mock('node:fs/promises', async original => ({ ...await original<typeof fs>() }));
afterEach(() => { vi.restoreAllMocks(); });

function deadPid(): number {
  const child = spawnSync(process.execPath, ['-e', ''], { timeout: 5_000, stdio: 'ignore' });
  expect(child.error).toBeUndefined();
  expect(child.status).toBe(0);
  expect(() => process.kill(child.pid, 0)).toThrowError(expect.objectContaining({ code: 'ESRCH' }));
  return child.pid;
}

describe('prebuilt package build lock', () => {
  it('lets the release index build reclaim a dead owner on this host', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'aiwg-prebuilt-lock-build-'));
    const repo = path.resolve(import.meta.dirname, '../../..');
    const lockPath = path.join(root, 'prebuilt/fortemi-core/.framework-build.lock');
    try {
      await mkdir(lockPath, { recursive: true });
      await writeFile(path.join(lockPath, 'owner'), `${deadPid()}:${randomUUID()}:${os.hostname()}\n`);
      await mkdir(path.join(root, 'tools/release'), { recursive: true });
      await copyFile(path.join(repo, 'tools/release/build-fortemi-core-indices.mjs'), path.join(root, 'tools/release/build-fortemi-core-indices.mjs'));
      await symlink(path.join(repo, 'src'), path.join(root, 'src'), 'junction');
      await writeFile(path.join(root, 'package.json'), '{"name":"aiwg","version":"1.0.0","type":"module"}\n');
      for (const kind of ['frameworks', 'addons', 'extensions', 'agents', 'behaviors']) {
        await mkdir(path.join(root, 'agentic/code', kind), { recursive: true });
      }
      await writeFile(path.join(root, 'agentic/code/agents/example.md'), '---\nname: example\ndescription: Fixture agent\n---\n# Example\n');

      const build = spawnSync(process.execPath, [
        '--import', pathToFileURL(path.join(repo, 'node_modules/tsx/dist/loader.mjs')).href,
        'tools/release/build-fortemi-core-indices.mjs',
      ], {
        cwd: root, timeout: 20_000, stdio: 'inherit',
        env: { ...process.env, AIWG_ROOT: root, HOME: root, XDG_DATA_HOME: path.join(root, 'data'),
          XDG_CONFIG_HOME: path.join(root, 'config'), XDG_CACHE_HOME: path.join(root, 'cache'),
          AIWG_ARTIFACTS_PATH: '', AIWG_PROJECT_ARTIFACTS_PATH: '', AIWG_PROJECT_AIWG_DIR: '' },
      });
      expect(build.error).toBeUndefined();
      expect(build.status).toBe(0);
      const manifest = JSON.parse(await readFile(path.join(root, 'prebuilt/fortemi-core/framework/manifest.json'), 'utf8'));
      expect(manifest.item_count).toBeGreaterThan(0);
      const exported = readPrebuiltExport(JSON.parse(await readFile(path.join(root, 'prebuilt/fortemi-core/framework/aiwg-fortemi-index-v2.json'), 'utf8')));
      expect(exported.items).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'example' })]));
      await expect(readFile(path.join(lockPath, 'owner'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(['live', 'other-host', 'legacy', 'malformed', 'bad-uuid', 'extra-field'] as const)(
    'retains a %s owner even when dead-owner recovery is enabled', async (kind) => {
      const root = await mkdtemp(path.join(os.tmpdir(), 'aiwg-prebuilt-lock-retained-'));
      const lockPath = path.join(root, '.framework-build.lock');
      const owner = kind === 'live' ? `${process.pid}:${randomUUID()}:${os.hostname()}\n`
        : kind === 'other-host' ? `${deadPid()}:${randomUUID()}:${os.hostname()}-other\n`
        : kind === 'legacy' ? `${deadPid()}:legacy\n`
        : kind === 'bad-uuid' ? `${deadPid()}:invalid:${os.hostname()}\n`
        : kind === 'extra-field' ? `${deadPid()}:${randomUUID()}:${os.hostname()}:extra\n` : `invalid:unknown:${os.hostname()}\n`;
      try {
        await mkdir(lockPath);
        await writeFile(path.join(lockPath, 'owner'), owner);
        await expect(acquireDirectoryLock(lockPath, { reclaimDeadOwner: true, timeoutMs: 30, pollMs: 5 }))
          .rejects.toBeInstanceOf(DirectoryLockContentionError);
        expect(await readFile(path.join(lockPath, 'owner'), 'utf8')).toBe(owner);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it('reclaims a missing owner only after the publication grace period', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'aiwg-unpublished-'));
    const lock = path.join(root, 'role-hook.lock');
    try {
      await mkdir(lock);
      const options = { reclaimDeadOwner: true, timeoutMs: 0 };
      await expect(acquireDirectoryLock(lock, options)).rejects.toBeInstanceOf(DirectoryLockContentionError);
      const stale = new Date(Date.now() - 3000);
      await utimes(lock, stale, stale);
      const release = await acquireDirectoryLock(lock, options);
      expect(await readFile(path.join(lock, 'owner'), 'utf8')).toMatch(new RegExp('^' + process.pid + ':'));
      await release();
      expect(await readdir(root)).toEqual([]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each(['dead', 'missing', 'live', 'empty'])('handles a %s recovery guard without nesting guards', async kind => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'aiwg-recovery-'));
    const lock = path.join(root, 'role-hook.lock'), guard = lock + '.recovery';
    try {
      const token = `${deadPid()}:${randomUUID()}:${os.hostname()}`;
      await mkdir(lock);
      await writeFile(path.join(lock, 'owner'), token);
      await mkdir(guard);
      if (kind !== 'missing') await writeFile(path.join(guard, 'owner'), kind === 'dead' ? token
        : kind === 'empty' ? '' : `${process.pid}:${randomUUID()}:${os.hostname()}`);
      const stale = new Date(Date.now() - 3000);
      await utimes(guard, stale, stale);
      const attempts = vi.spyOn(fs, 'mkdir');
      const pending = acquireDirectoryLock(lock, { reclaimDeadOwner: true, timeoutMs: 0 });
      if (kind === 'live' || kind === 'empty') {
        await expect(pending).rejects.toBeInstanceOf(DirectoryLockContentionError);
        expect(await readFile(path.join(lock, 'owner'), 'utf8')).toBe(token);
      } else {
        const release = await pending;
        await release();
        expect(await readdir(root)).toEqual([]);
      }
      expect(attempts.mock.calls.flat()).not.toContain(guard + '.recovery');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each(['publish', 'disappear'])('treats a last-moment ownerless directory race as contention (%s)', async race => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'aiwg-unpublished-'));
    const lock = path.join(root, 'role-hook.lock'), owner = path.join(lock, 'owner');
    const token = `${process.pid}:${randomUUID()}:${os.hostname()}`;
    try {
      await mkdir(lock);
      const stale = new Date(Date.now() - 3000);
      await utimes(lock, stale, stale);
      const remove = fs.rmdir;
      vi.spyOn(fs, 'rmdir').mockImplementationOnce(async dir => {
        expect(dir).toBe(lock);
        if (race === 'publish') await writeFile(owner, token);
        else await remove(dir);
        return remove(dir);
      });
      await expect(acquireDirectoryLock(lock, { reclaimDeadOwner: true, timeoutMs: 0 }))
        .rejects.toBeInstanceOf(DirectoryLockContentionError);
      if (race === 'publish') expect(await readFile(owner, 'utf8')).toBe(token);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each(['before', 'after'])('refuses a replacement lease %s atomic publication', async when => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'aiwg-publication-'));
    const lock = path.join(root, 'role-hook.lock'), owner = path.join(lock, 'owner');
    const replacement = `${process.pid}:${randomUUID()}:${os.hostname()}\n`;
    try {
      const publish = fs.link;
      vi.spyOn(fs, 'link').mockImplementationOnce(async (temp, destination) => {
        expect(destination).toBe(owner);
        await expect(readFile(owner)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readFile(temp, 'utf8')).toMatch(new RegExp('^' + process.pid + ':'));
        if (when === 'after') await publish(temp, destination);
        await rm(lock, { recursive: true });
        await mkdir(lock);
        await writeFile(owner, replacement);
        if (when === 'before') await publish(temp, destination);
      });
      await expect(acquireDirectoryLock(lock, { timeoutMs: 0 })).rejects.toBeInstanceOf(DirectoryLockContentionError);
      expect(await readFile(owner, 'utf8')).toBe(replacement);
      expect(await readdir(root)).toEqual(['role-hook.lock']);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('wakes an active poll immediately on abort', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'aiwg-poll-'));
    const lock = path.join(root, 'held');
    const controller = new AbortController();
    try {
      await acquireDirectoryLock(lock);
      const pending = acquireDirectoryLock(lock, { pollMs: 30_000, signal: controller.signal });
      await vi.waitFor(() => expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1));
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(await readdir(root)).toEqual(['held']);
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 2000);

  it('serializes concurrent package readers and builders', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'aiwg-prebuilt-lock-'));
    const lockPath = path.join(root, '.framework-build.lock');
    try {
      const releaseFirst = await acquireDirectoryLock(lockPath);
      let secondAcquired = false;
      const second = acquireDirectoryLock(lockPath, { timeoutMs: 2_000, pollMs: 10 })
        .then((release) => {
          secondAcquired = true;
          return release;
        });

      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(secondAcquired).toBe(false);
      await releaseFirst();

      const releaseSecond = await second;
      expect(secondAcquired).toBe(true);
      await releaseSecond();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('times out without deleting another process owner lock', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'aiwg-prebuilt-lock-timeout-'));
    const lockPath = path.join(root, '.framework-build.lock');
    try {
      const release = await acquireDirectoryLock(lockPath);
      const owner = await readFile(path.join(lockPath, 'owner'), 'utf8');
      await expect(acquireDirectoryLock(lockPath, { timeoutMs: 30, pollMs: 5 }))
        .rejects.toThrow(/timed out waiting for build lock/);
      await expect(readFile(path.join(lockPath, 'owner'), 'utf8')).resolves.toBe(owner);
      await release();
      const releaseAfter = await acquireDirectoryLock(lockPath, { timeoutMs: 30, pollMs: 5 });
      await releaseAfter();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
