// Offline client running in the real private netns, including the loopback relay.
import { createConnection } from 'node:net';
import { readlinkSync, existsSync } from 'node:fs';
const config = JSON.parse(Buffer.from(process.argv.at(-1), 'base64'));
const { verifyRunningRoleBoundary } = await import(config.checkScript);
const direct = options => new Promise(resolve => {
  const socket = createConnection(options);
  socket.setTimeout(250, () => socket.destroy());
  socket.on('error', () => resolve(false)); socket.on('connect', () => { socket.destroy(); resolve(true); });
  socket.on('close', () => resolve(false));
});
const tunnel = host => new Promise((resolve, reject) => {
  const url = new URL(process.env.HTTPS_PROXY);
  const socket = createConnection({ host: url.hostname, port: Number(url.port) }); let output = '';
  socket.setTimeout(15000, () => { socket.destroy(); reject(new Error('fixture deadline')); });
  socket.on('error', reject); socket.on('data', chunk => { output += chunk; }); socket.on('close', () => resolve(output));
  socket.on('connect', () => socket.write(`CONNECT ${host}:${config.port} HTTP/1.1\r\n\r\noffline-ping`));
});
const output = { verified: await verifyRunningRoleBoundary(config), namespace: readlinkSync('/proc/self/ns/net'),
  proxySocket: existsSync('/run/aiwg-role/egress.sock'), argv: process.argv.slice(2),
  proxy: Object.fromEntries(['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy','NO_PROXY','no_proxy'].map(name => [name, process.env[name]])) };
if (config.protocol) {
  const raw = request => new Promise(resolve => {
    const url = new URL(process.env.HTTPS_PROXY), socket = createConnection({ host: url.hostname, port: Number(url.port) }); let reply = '';
    socket.on('error', () => resolve(reply)); socket.on('data', bytes => { reply += bytes; }); socket.on('close', () => resolve(reply));
    socket.on('connect', () => socket.write(request));
  });
  output.oversized = await raw('x'.repeat(8193));
  output.slow = await raw('C');
  output.idle = await raw(`CONNECT public.example.test:${config.port} HTTP/1.1\r\n\r\n`);
  output.excess = await Promise.all(Array.from({ length: 3 }, () => raw('C')));
  output.stalled = await Promise.all(Array.from({ length: 2 }, () => raw(`CONNECT stalled.example.test:443 HTTP/1.1\r\n\r\n`)));
  output.backlog = await raw('C');
  process.stdout.write(JSON.stringify(output));
} else if (config.hold) {
  process.stdin.once('data', chunk => process.stderr.write(chunk));
  process.stdout.write(JSON.stringify({ ...output, ready: true }) + '\n');
  if (config.handleSignal) process.on('SIGTERM', () => { process.stdout.write('handled-SIGTERM\n'); process.exit(37); });
  setInterval(() => {}, 1000);
} else {
  output.direct = await Promise.all([{ path: config.abstract }, { host: '127.0.0.1', port: config.port },
    { host: config.lan, port: config.port }].map(direct));
  if (process.env.HTTPS_PROXY) {
    output.refused = await Promise.all(['127.0.0.1', config.lan, 'private.example.test', 'mixed.example.test'].map(tunnel));
    output.permitted = await tunnel('public.example.test');
    output.rebinding = await tunnel('public.example.test');
  }
  process.stdout.write(JSON.stringify(output)); process.exitCode = config.exitCode ?? 0;
}
