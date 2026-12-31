// Real local sockets; no host configuration or external network access.
import { createServer, createConnection } from 'node:net';
import { stat, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { openRoleDecisionChannel, requestRoleDecision, ROLE_REQUEST_MS } from '../../../tools/ralph-external/lib/worker-role-channel.mjs';
const cleanup: Array<() => unknown> = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });
async function channel(decide: (payload: unknown) => unknown) {
  const result = await openRoleDecisionChannel(decide); cleanup.push(() => result.close()); return result;
}
const raw = (path: string, bytes: Buffer | string, end = true): Promise<any> => new Promise((resolve, reject) => {
  const socket = createConnection(path); let output = '';
  socket.on('error', () => resolve({ decision: 'deny', reason: 'connection error' }));
  socket.on('connect', () => { socket.write(bytes); if (end) socket.end(); });
  socket.on('data', chunk => { output += chunk; });
  socket.on('end', () => { try { resolve(JSON.parse(output)); } catch (error) { reject(error); } });
});
describe('launch-owned role decision channel', () => {
  it('passes only raw payload to a host closure, returns only a decision and removes its private socket', async () => {
    const calls: unknown[] = [];
    const c = await channel(payload => { calls.push(payload); return { decision: 'allow', reason: 'Within pinned role' }; });
    expect((await stat(join(c.path, '..'))).mode & 0o777).toBe(0o700);
    expect((await stat(c.path)).mode & 0o777).toBe(0o600);
    const payload = { tool_name: 'Read', context: { role: 'forged' }, approved: true };
    expect(await requestRoleDecision(Buffer.from(JSON.stringify(payload)), c.path)).toEqual({ decision: 'allow', reason: 'Within pinned role' });
    expect(calls).toEqual([payload]);
    await cleanup.pop()!();
    await expect(stat(c.path)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(requestRoleDecision(Buffer.from('{}'), c.path)).rejects.toThrow('unavailable');
  });
  it('denies malformed, invalid UTF-8 and oversized messages before calling the host decision', async () => {
    const seen: unknown[] = [], c = await channel(value => { seen.push(value); return { decision: 'allow', reason: 'Should not run' }; });
    for (const bytes of ['{bad\0', Buffer.from([0xff, 0]), Buffer.alloc(262145, 32), '{}', '{}\0{}']) {
      expect((await raw(c.path, bytes)).decision).toBe('deny');
    }
    expect(seen).toEqual([]);
    await expect(requestRoleDecision(Buffer.from('{}\0{}'), c.path)).rejects.toThrow('Invalid role hook input');
    await expect(requestRoleDecision(Buffer.alloc(262145), c.path)).rejects.toThrow('exceeds bound');
  });
  it.each([{ decision: 'allow', reason: '/host/private/path' }, { decision: 'allow', reason: 'ok', receipt: 'secret' },
    { decision: 'invalid', reason: 'no' }, { decision: 'allow', reason: 'x'.repeat(1025) }, null])('refuses unsafe or malformed host replies: %j', async reply => {
    const c = await channel(() => reply);
    expect((await requestRoleDecision(Buffer.from('{}'), c.path)).decision).toBe('deny');
  });
  it('fails closed on a decision error', async () => {
    const c = await channel(() => { throw new Error('/host/private/path'); });
    expect(await requestRoleDecision(Buffer.from('{}'), c.path)).toEqual({ decision: 'deny', reason: 'Role authorization channel unavailable' });
  });
  it('bounds slow input and excess concurrent connections using an absolute deadline', async () => {
    const c = await channel(() => { throw new Error('Incomplete request'); });
    const start = Date.now();
    const replies = await Promise.all(Array.from({ length: 10 }, () => raw(c.path, '{', false)));
    expect(replies.every(reply => reply.decision === 'deny')).toBe(true);
    expect(Date.now() - start).toBeLessThan(ROLE_REQUEST_MS + 4000);
  }, ROLE_REQUEST_MS + 5000);
  it('bounds ongoing decisions even after timed-out clients disconnect', async () => {
    const release: Array<(value: unknown) => void> = [];
    const c = await channel(() => new Promise(resolve => release.push(resolve)));
    const responses = await Promise.all(Array.from({ length: 8 }, () => requestRoleDecision(Buffer.from('{}'), c.path)));
    expect(responses.every((reply: any) => reply.decision === 'deny')).toBe(true);
    expect((await requestRoleDecision(Buffer.from('{}'), c.path)).decision).toBe('deny');
    expect(release).toHaveLength(8);
    for (const resolve of release) resolve({ decision: 'allow', reason: 'Too late' });
  }, ROLE_REQUEST_MS + 5000);
  it.each(['malformed', 'oversized', 'slow'])('blocks an invalid peer response: %s', async mode => {
    const root = await mkdtemp(join(tmpdir(), 'role-peer-')); cleanup.push(() => rm(root, { recursive: true, force: true }));
    const path = join(root, 'socket');
    const peers = new Set<any>();
    const server = createServer({ allowHalfOpen: true }, socket => {
      peers.add(socket); socket.on('error', () => {}); socket.resume();
      socket.once('data', () => { if (mode !== 'slow') socket.end(mode === 'malformed' ? '{bad' : 'x'.repeat(4097)); });
    });
    await new Promise<void>(resolve => server.listen(path, resolve));
    cleanup.push(() => new Promise<void>(resolve => { for (const socket of peers) socket.destroy(); server.close(() => resolve()); }));
    await expect(requestRoleDecision(Buffer.from('{}'), path)).rejects.toThrow('unavailable');
  }, ROLE_REQUEST_MS + 5000);
});
