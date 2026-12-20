// Transport guards use synthetic streams so no TLS probe or live server can mask the branch.
import { Agent, request } from 'node:https';
import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { requestOpenBaoJson } from '../../../src/decision/openbao-transport.js';
vi.mock('node:https', async importOriginal => ({ ...await importOriginal<typeof import('node:https')>(), request: vi.fn() }));
afterEach(() => vi.clearAllMocks());
const options = { method: 'GET', headers: {} };
it.each(['https://other.example/v1/key', 'http://signing.example/v1/key'])('O1 refuses signing origin/protocol changes before transport: %s', async url => {
  vi.mocked(request).mockImplementation(() => { throw new Error('unexpected transport dispatch'); });
  const agent = new Agent();
  try {
    await expect(requestOpenBaoJson(new URL(url), { kind: 'signing', origin: 'https://signing.example', agent }, options)).rejects.toMatchObject({ reason: 'malformed' });
    expect(request).not.toHaveBeenCalled();
  } finally { agent.destroy(); }
});
it('O2 caps streamed responses at 64 KiB even when no protected JSON decoder runs', async () => {
  const destroyed = vi.fn();
  vi.mocked(request).mockImplementation(((_url: any, _options: any, respond: any) => {
    const req = new EventEmitter() as any; req.destroy = destroyed;
    req.end = () => queueMicrotask(() => {
      const res = new EventEmitter() as any; res.headers = {}; res.statusCode = 503;
      respond(res);
      res.emit('data', Buffer.alloc(32 * 1024)); res.emit('data', Buffer.alloc(32 * 1024)); res.emit('data', Buffer.alloc(1));
      res.emit('end');
    });
    return req;
  }) as any);
  const agent = new Agent();
  try {
    await expect(requestOpenBaoJson(new URL('https://signing.example/v1/key'), { kind: 'signing', origin: 'https://signing.example', agent }, options)).rejects.toMatchObject({ reason: 'malformed' });
    expect(destroyed).toHaveBeenCalledTimes(1);
  } finally { agent.destroy(); }
});
