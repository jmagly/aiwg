// Host-only CONNECT proxy. Resolver/connector injection is an in-process test seam.
import { createServer, createConnection, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { chmod, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { roleAddressAllowed, parseRoleConnect, requireDirectRoleEgress } from './worker-role-network-policy.mjs';
export const ROLE_PROXY_LIMITS = Object.freeze({ headerBytes: 8192, connections: 16, connectMs: 5000, headerMs: 5000, idleMs: 600000, audit: 32 });
export async function openRoleProxy(directory, { resolve = host => lookup(host, { all: true, verbatim: true }),
  connect = options => createConnection(options), interfaces, audit = record => process.stderr.write(`${JSON.stringify(record)}\n`),
  environment = process.env, limits = ROLE_PROXY_LIMITS } = {}) {
  requireDirectRoleEgress(environment);
  const path = join(directory, 'egress.sock'), sockets = new Set(), upstreams = new Set(), resolutions = new Set();
  let audited = 0, closed = false;
  const server = createServer({ allowHalfOpen: true }, socket => {
    let upstream;
    socket.on('error', () => upstream?.destroy());
    if (sockets.size >= limits.connections || resolutions.size >= limits.connections || closed) { socket.destroy(); return; }
    sockets.add(socket);
    let header = Buffer.alloc(0), pending = false, ended = false;
    const release = () => { ended = true; clearTimeout(timer); sockets.delete(socket); };
    socket.once('close', release);
    socket.setTimeout(limits.idleMs, () => { socket.destroy(); upstream?.destroy(); });
    let timer = setTimeout(() => refuse(408, 'Proxy header deadline'), limits.headerMs);
    const refuse = (code, message, target) => {
      if (ended) return;
      ended = true; clearTimeout(timer); upstream?.destroy();
      if (target && audited++ < limits.audit) {
        // Only the validated authority; never a request/header or resolver error.
        try { audit({ event: 'role-egress-refused', host: target.host, port: target.port }); } catch { /* audit cannot widen */ }
      }
      socket.end(`HTTP/1.1 ${code} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy());
      socket.setTimeout(1000, () => socket.destroy());
    };
    const establish = async (target, extra) => {
      clearTimeout(timer);
      timer = setTimeout(() => refuse(504, 'Proxy connect deadline', target), limits.connectMs);
      try {
        // Literal IPs still pass the identical address and host-interface checks.
        let addresses;
        if (isIP(target.host)) addresses = [{ address: target.host, family: isIP(target.host) }];
        else {
          const job = Promise.resolve().then(() => resolve(target.host));
          resolutions.add(job);
          try { addresses = await job; } finally { resolutions.delete(job); }
        }
        if (ended || socket.destroyed) return;
        if (!Array.isArray(addresses) || !addresses.length || addresses.length > 64
          || addresses.some(entry => !entry || !roleAddressAllowed(entry.address, interfaces))) {
          refuse(403, 'Proxy destination refused', target); return;
        }
        const address = addresses[0].address;
        // Connect exactly once to a checked numeric address; no DNS second lookup,
        // redirects, proxy environment or Happy Eyeballs fallback at the connector.
        upstream = connect({ host: address, family: isIP(address), port: target.port, allowHalfOpen: true });
        let connected = false;
        upstream.on('error', () => { if (connected) { socket.destroy(); upstream.destroy(); } else refuse(502, 'Proxy connection failed', target); });
        upstream.setTimeout(limits.idleMs, () => { socket.destroy(); upstream.destroy(); });
        upstreams.add(upstream); upstream.once('close', () => upstreams.delete(upstream));
        upstream.once('connect', () => {
          if (ended || socket.destroyed) { upstream.destroy(); return; }
          connected = true;
          clearTimeout(timer);
          socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (extra.length) upstream.write(extra);
          socket.pipe(upstream); upstream.pipe(socket); socket.resume();
        });
      } catch { refuse(502, 'Proxy resolution or connection failed', target); }
    };
    socket.on('data', chunk => {
      if (pending || ended) return;
      header = Buffer.concat([header, chunk]);
      const end = header.indexOf('\r\n\r\n');
      if ((end < 0 && header.length > limits.headerBytes) || end + 4 > limits.headerBytes) { refuse(431, 'Proxy header too large'); return; }
      if (end < 0) return;
      pending = true; socket.pause();
      let target;
      try { target = parseRoleConnect(header.subarray(0, end).toString('latin1')); }
      catch { refuse(405, 'CONNECT host:port required'); return; }
      void establish(target, header.subarray(end + 4));
      header = Buffer.alloc(0);
    });
    socket.once('end', () => { if (!pending) socket.destroy(); });
  });
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(path, resolve); });
    await chmod(path, 0o600);
  } catch (error) { server.close(); await rm(path, { force: true }); throw error; }
  return { path, async close() {
    closed = true;
    for (const socket of sockets) socket.destroy(new Error('Role proxy shutdown'));
    for (const upstream of upstreams) upstream.destroy();
    await new Promise(resolve => server.close(resolve));
    await rm(path, { force: true });
  } };
}
