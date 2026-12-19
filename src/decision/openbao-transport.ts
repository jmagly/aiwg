// Bounded OpenBao HTTP mechanics with separate Jev and registered signing policies.
import { Agent, request } from 'node:https';

export type TransportReason = 'unreachable' | 'timeout' | 'cancelled' | 'malformed';
export class OpenBaoTransportError extends Error {
  constructor(readonly reason: TransportReason) { super(`OpenBao transport: ${reason}`); }
}
export interface OpenBaoReply { status: number; json: any }
interface RequestOptions {
  method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal;
  deadline?: number; timeoutMs?: number;
}
type Policy = { kind: 'jev'; ca?: Buffer } | { kind: 'signing'; origin: string; agent: Agent };

export function requestOpenBaoJson(url: URL, policy: Policy, options: RequestOptions): Promise<OpenBaoReply> {
  return new Promise((resolve, reject) => {
    const limit = Math.min(10_000, options.timeoutMs ?? 10_000, (options.deadline ?? Infinity) - Date.now());
    if (options.signal?.aborted) return reject(new OpenBaoTransportError('cancelled'));
    if (limit <= 0) return reject(new OpenBaoTransportError('timeout'));
    if (policy.kind === 'signing' && (url.origin !== policy.origin || url.protocol !== 'https:')) return reject(new OpenBaoTransportError('malformed'));
    let settled = false;
    const finish = (reason?: TransportReason, reply?: OpenBaoReply) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      if (reason) { req.destroy(); reject(new OpenBaoTransportError(reason)); }
      else resolve(reply!);
    };
    const abort = () => finish('cancelled');
    const req = request(url, { method: options.method, headers: options.headers, timeout: limit,
      ...(policy.kind === 'signing' ? { agent: policy.agent } : { ca: policy.ca }), rejectUnauthorized: true }, res => {
      const chunks: Buffer[] = [];
      let size = 0;
      if (policy.kind === 'signing' && res.headers['content-encoding'] && res.headers['content-encoding'] !== 'identity') return finish('malformed');
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 64 * 1024) finish('malformed');
        else chunks.push(chunk);
      });
      res.on('error', () => finish('unreachable'));
      res.on('aborted', () => finish('unreachable'));
      res.on('end', () => {
        let json: unknown;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { json = null; }
        finish(undefined, { status: res.statusCode ?? 0, json });
      });
    });
    const timer = setTimeout(() => finish('timeout'), limit);
    options.signal?.addEventListener('abort', abort, { once: true });
    req.on('error', () => finish('unreachable'));
    req.on('timeout', () => finish('timeout'));
    req.end(options.body);
  });
}

export function signingOpenBaoTransport(origin: string, ca: Buffer) {
  // Supplying ca replaces Node's default trust roots. Never share the global Agent.
  const agent = new Agent({ ca, keepAlive: false, rejectUnauthorized: true });
  return {
    request: (path: string, options: RequestOptions) => requestOpenBaoJson(new URL(path, origin), { kind: 'signing', origin, agent }, options),
    dispose: () => agent.destroy(),
  };
}
