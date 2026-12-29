// Opt-in isolated TLS dev server; OpenBao generates a throwaway CA and leaf certificate.
import { spawn } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { signingOpenBaoTransport } from '../../../src/decision/openbao-transport.js';
import { childTempEnv } from '../../helpers/child-temp-env.mjs';
export async function localOpenBao(binary: string, home: string) {
  const directory = join(home, 'bao'); await mkdir(directory, { mode: 0o700 });
  const listener = createServer(); await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = (listener.address() as { port: number }).port; await new Promise<void>(resolve => listener.close(() => resolve()));
  const child = spawn(binary, ['server', '-dev', '-dev-tls', `-dev-tls-cert-dir=${directory}`,
    `-dev-listen-address=127.0.0.1:${port}`, '-dev-root-token-id=synthetic-dev-root'],
  { env: { ...childTempEnv(), HOME: home, PATH: process.env.PATH }, cwd: directory, stdio: 'ignore' });
  let spawnFailed = false; child.on('error', () => { spawnFailed = true; });
  const stop = async () => {
    if (spawnFailed || child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>(resolve => child.once('exit', () => resolve())); child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
    try { await exited; } finally { clearTimeout(timer); }
  };
  try {
    let ca: Buffer | undefined; const deadline = Date.now() + 15000;
    while (Date.now() < deadline && !ca) {
      if (spawnFailed || child.exitCode !== null) throw new Error('ISOLATED_OPENBAO_START_FAILED');
      for (const file of await readdir(directory)) if (file.endsWith('.pem')) {
        const bytes = await readFile(join(directory, file));
        try { if (new X509Certificate(bytes).ca) ca = bytes; } catch { /* Generated keys are not certificates. */ }
      }
      if (!ca) await new Promise(resolve => setTimeout(resolve, 30));
    }
    if (!ca) throw new Error('ISOLATED_OPENBAO_CA_MISSING');
    const origin = `https://127.0.0.1:${port}`, admin = signingOpenBaoTransport(origin, ca);
    const request = async (path: string, method: string, body?: object) => {
      const response = await admin.request(path, { method, headers: { 'X-Vault-Token': 'synthetic-dev-root', 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined, deadline: Date.now() + 2000 });
      if (![200, 204].includes(response.status)) throw new Error(`ISOLATED_OPENBAO_SETUP_${response.status}`);
      return response.json;
    };
    try {
      while (true) {
        try { await request('/v1/sys/health?help=1', 'GET'); break; }
        catch { if (Date.now() >= deadline) throw new Error('ISOLATED_OPENBAO_NOT_READY'); await new Promise(resolve => setTimeout(resolve, 30)); }
      }
      await request('/v1/sys/mounts/transit', 'POST', { type: 'transit' });
      await request('/v1/transit/keys/ledger', 'POST', { type: 'ed25519', derived: false, exportable: false, allow_plaintext_backup: false });
      await request('/v1/sys/policies/acl/qualification-test', 'PUT', { policy:
        'path "transit/keys/ledger" { capabilities = ["read"] }\npath "transit/sign/ledger" { capabilities = ["update"] }' });
      const token = (await request('/v1/auth/token/create', 'POST', { policies: ['qualification-test'], ttl: '10m', no_default_policy: true })).auth.client_token;
      const metadata = (await request('/v1/transit/keys/ledger', 'GET')).data;
      const publicSpkiDer = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(metadata.keys['1'].public_key, 'base64')]).toString('base64');
      return { origin, ca, token, publicSpkiDer, stop };
    } finally { admin.dispose(); }
  } catch (error) { await stop(); throw error; }
}
