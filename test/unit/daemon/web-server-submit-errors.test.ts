/** Regression coverage for async submit error handling (#4866). */
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { WebServer } from '../../../tools/daemon/web-server.mjs';

// Dispatch locally: no sockets, providers, settings, or shared test helpers.
function submitRequest() {
  const submit = vi.fn();
  const server = new WebServer({
    token: 'submit-test-token',
    daemonSupervisor: { submit },
  });
  const req = Object.assign(new EventEmitter(), {
    method: 'POST',
    url: '/api/submit',
    headers: {
      host: 'localhost',
      authorization: 'Bearer submit-test-token',
      'content-type': 'application/json',
    },
  });
  const res = {
    headersSent: false,
    setHeader: vi.fn(),
    writeHead: vi.fn(),
    end: vi.fn(),
  };
  return { server, submit, req, res };
}

describe('WebServer submit errors', () => {
  it.each(['{not json', '{"prompt":', '{"prompt":"work"} trailing'])(
    'responds with JSON and resolves dispatch for malformed body %s',
    async (body) => {
      const { server, submit, req, res } = submitRequest();
      const handling = server._handleRequest(req, res);
      req.emit('data', body);
      req.emit('end');

      await expect(handling).resolves.toBeUndefined();
      expect(res.writeHead).toHaveBeenCalledExactlyOnceWith(500, {
        'Content-Type': 'application/json',
      });
      expect(res.end).toHaveBeenCalledExactlyOnceWith(
        JSON.stringify({ error: 'Invalid JSON body' }),
      );
      expect(submit).not.toHaveBeenCalled();
    },
  );

  it('responds with JSON and resolves dispatch when the body stream fails', async () => {
    const { server, submit, req, res } = submitRequest();
    const handling = server._handleRequest(req, res);
    req.emit('error', new Error('Request body interrupted'));

    await expect(handling).resolves.toBeUndefined();
    expect(res.writeHead).toHaveBeenCalledExactlyOnceWith(500, {
      'Content-Type': 'application/json',
    });
    expect(res.end).toHaveBeenCalledExactlyOnceWith(
      JSON.stringify({ error: 'Request body interrupted' }),
    );
    expect(submit).not.toHaveBeenCalled();
  });
});
