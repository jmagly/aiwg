// Covers IPC notification broadcast without a live socket.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { IPCServer } from '../../../tools/daemon/ipc-server.mjs';

const createMockSocket = () => Object.assign(new EventEmitter(), {
  write: vi.fn(), end: vi.fn(), destroyed: false,
});

describe('IPCServer output', () => {
  let server;
  beforeEach(() => {
    server = new IPCServer('/unused/mock.sock');
  });

  describe('broadcast', () => {
    let socket1, socket2;

    beforeEach(() => {
      socket1 = createMockSocket();
      socket2 = createMockSocket();
      server.clients.add(socket1);
      server.clients.add(socket2);
    });

    it('sends notification to all clients', () => {
      server.broadcast('event', { data: 'test' });

      const expected = JSON.stringify({
        jsonrpc: '2.0',
        method: 'event',
        params: { data: 'test' },
      }) + '\n';

      expect(socket1.write).toHaveBeenCalledWith(expected);
      expect(socket2.write).toHaveBeenCalledWith(expected);
    });

    it('skips destroyed sockets', () => {
      socket1.destroyed = true;
      server.broadcast('event', { data: 'test' });
      expect(socket1.write).not.toHaveBeenCalled();
      expect(socket2.write).toHaveBeenCalled();
    });

    it('ignores write errors', () => {
      socket1.write = vi.fn(() => {
        throw new Error('Write failed');
      });
      expect(() => server.broadcast('event', {})).not.toThrow();
    });
  });
});
