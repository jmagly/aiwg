// Throwaway local CA and OpenBao transit server with an in-memory signing key.
import { execFileSync } from 'node:child_process';
import { createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { childTempEnv } from '../../helpers/child-temp-env.mjs';
import type { TransitProvider } from '../../../src/effects/transit-signer.js';
export async function transitHttpsFixture(privateKey = generateKeyPairSync('ed25519').privateKey) {
  const directory = await mkdtemp(join(tmpdir(), 'transit-https-'));
  const openssl = (args: string[]) => execFileSync('openssl', args, { cwd: directory, env: childTempEnv(), timeout: 20_000, stdio: 'ignore' });
  try {
    openssl(['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=transit-test-ca', '-keyout', 'ca.key', '-out', 'ca.pem']);
    openssl(['req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-subj', '/CN=localhost', '-keyout', 'server.key', '-out', 'server.csr']);
    await writeFile(join(directory, 'ext.cnf'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\nbasicConstraints=CA:FALSE\n');
    openssl(['x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '1', '-extfile', 'ext.cnf', '-out', 'server.pem']);
    const ca = await readFile(join(directory, 'ca.pem'));
    const publicKey = createPublicKey(privateKey);
    const publicSpkiDer = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const operations: string[] = [], connections: string[] = [], signBodies: any[] = [], inputs: Buffer[] = [];
    const state = {
      metadata: { type: 'ed25519', derived: false, supports_signing: true, exportable: false,
        allow_plaintext_backup: false, latest_version: 1, min_encryption_version: 0,
        keys: { '1': { public_key: publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64') } } } as any,
      login: { auth: { client_token: 'synthetic-owned-token', lease_duration: 60, renewable: false } } as any,
      signature: undefined as any,
      intercept: (_path: string, _response: ServerResponse): boolean | Promise<boolean> => false,
    };
    const server = createServer({ key: await readFile(join(directory, 'server.key')), cert: await readFile(join(directory, 'server.pem')) }, async (req, res) => {
      const path = req.url!;
      operations.push(`${req.method} ${path}`);
      connections.push(String(req.headers.connection));
      const chunks: Buffer[] = [];
      try { for await (const chunk of req) chunks.push(Buffer.from(chunk)); } catch { return; }
      if (await state.intercept(path, res)) return;
      res.setHeader('content-type', 'application/json');
      if (path === '/v1/auth/approle/login') {
        const body = JSON.parse(Buffer.concat(chunks).toString());
        if (body.role_id !== 'synthetic-role-id' || body.secret_id !== 'synthetic-secret-id') return res.writeHead(403).end('{}');
        res.end(JSON.stringify(state.login));
      } else if (!['synthetic-owned-token', 'synthetic-borrowed-token'].includes(String(req.headers['x-vault-token']))) res.writeHead(403).end('{}');
      else if (path === '/v1/transit/keys/ledger') res.end(JSON.stringify({ data: state.metadata }));
      else if (path === '/v1/transit/sign/ledger') {
        const body = JSON.parse(Buffer.concat(chunks).toString()); signBodies.push(body);
        if (body.key_version !== 1 && !state.signature) return res.writeHead(400).end('{}');
        const bytes = Buffer.from(body.input, 'base64'); inputs.push(bytes);
        res.end(JSON.stringify({ data: state.signature ?? { signature: `vault:v1:${sign(null, bytes, privateKey).toString('base64')}`, key_version: 1 } }));
      } else if (path === '/v1/auth/token/revoke-self') res.writeHead(204).end();
      else res.writeHead(404).end('{}');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const provider: TransitProvider = { id: 'transit-test', kind: 'transit', publicSpkiDer, interaction: 'none', qualification: null,
      escrowLocations: [], origin, caFile: join(directory, 'ca.pem'), mount: 'transit', key: 'ledger', keyVersion: 1,
      auth: { method: 'approle', mount: 'approle', role: 'signer', roleIdRef: 'role-id', secretIdRef: 'secret-id',
        maxTtlSeconds: 60, secretIdUseBudget: 1, policyEvidence: { digest: `sha256:${'1'.repeat(64)}` } } };
    return { provider, ca, publicKey, state, operations, connections, signBodies, inputs,
      readInput: async (ref: string) => ref === 'role-id' ? 'synthetic-role-id' : ref === 'secret-id' ? 'synthetic-secret-id' : 'synthetic-borrowed-token',
      async stop() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); },
      async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(directory, { recursive: true, force: true }); } };
  } catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
}
