import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { IPCServer, ErrorCodes } from '../../../tools/daemon/ipc-server.mjs';

const createMockSocket = () => {
  const socket = new EventEmitter();
  socket.write = vi.fn();
  socket.end = vi.fn();
  socket.destroyed = false;
  return socket;
};

describe('IPCServer response encoding', () => {
  let server;
  beforeEach(() => { server = new IPCServer('/unused/mock.sock'); });

  describe('_sendResponse', () => {
    let socket;

    beforeEach(() => {
      socket = createMockSocket();
    });

    it('sends valid JSON-RPC response', () => {
      server._sendResponse(socket, 1, { data: 'test' });

      const response = JSON.parse(socket.write.mock.calls[0][0]);
      expect(response).toEqual({
        jsonrpc: '2.0',
        result: { data: 'test' },
        id: 1,
      });
    });

    it('includes newline delimiter', () => {
      server._sendResponse(socket, 1, {});
      expect(socket.write.mock.calls[0][0]).toMatch(/\n$/);
    });

    it('skips write on destroyed socket', () => {
      socket.destroyed = true;
      server._sendResponse(socket, 1, {});
      expect(socket.write).not.toHaveBeenCalled();
    });

    it('uses null for undefined result', () => {
      server._sendResponse(socket, 1, undefined);
      const response = JSON.parse(socket.write.mock.calls[0][0]);
      expect(response.result).toBeNull();
    });
  });

  describe('_sendError', () => {
    let socket;

    beforeEach(() => {
      socket = createMockSocket();
    });

    it('sends valid JSON-RPC error', () => {
      server._sendError(socket, 1, ErrorCodes.INTERNAL_ERROR, 'Test error');

      const response = JSON.parse(socket.write.mock.calls[0][0]);
      expect(response).toEqual({
        jsonrpc: '2.0',
        error: {
          code: ErrorCodes.INTERNAL_ERROR,
          message: 'Test error',
        },
        id: 1,
      });
    });

    it('includes newline delimiter', () => {
      server._sendError(socket, 1, -32000, 'Error');
      expect(socket.write.mock.calls[0][0]).toMatch(/\n$/);
    });

    it('skips write on destroyed socket', () => {
      socket.destroyed = true;
      server._sendError(socket, 1, -32000, 'Error');
      expect(socket.write).not.toHaveBeenCalled();
    });

    it('uses null id when id is undefined', () => {
      server._sendError(socket, undefined, -32000, 'Error');
      const response = JSON.parse(socket.write.mock.calls[0][0]);
      expect(response.id).toBeNull();
    });
  });

});
