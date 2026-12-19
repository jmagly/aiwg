// Opt-in OpenBao dev-only test; no shared endpoint, image pulls or real credentials.
import { spawn, spawnSync } from 'node:child_process';
import { X509Certificate, randomUUID, randomBytes, verify } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { childTempEnv } from '../../helpers/child-temp-env.mjs';
import { signingOpenBaoTransport } from '../../../src/decision/openbao-transport.js';
import { transitSignerProvider, TRANSIT_UNSAFE_ENV, type TransitProvider } from '../../../src/effects/transit-signer.js';
import { signVerifiedPae } from '../../../src/effects/keys.js';
import { canonicalJson, dssePae } from '../../../src/security/artifact-trust.js';
import { sha256Digest } from '../../../src/effects/identity.js';
import { EffectLedger, initLedgerKeyring, recordIntent } from '../../../src/effects/ledger.js';
import { writeCheckpoint } from '../../../src/effects/checkpoint.js';
import { verifyLedger } from '../../../src/effects/verify.js';
import { memoryCheckpointSink } from '../../../src/effects/checkpoint-sinks.js';
import { comment, scope } from './helpers.js';

it.skipIf(process.env.AIWG_TEST_OPENBAO_DEV !== '1')('real isolated dev server: AppRole and borrowed-token signatures verify offline', async ctx => {
  const directory = await mkdtemp(join(tmpdir(), 'aiwg-bao-dev-'));
  const env = { ...childTempEnv(), PATH: process.env.PATH, HOME: directory, DOCKER_CONFIG: join(directory, 'docker') };
  const run = (command: string, args: string[]) => spawnSync(command, args, { env, cwd: directory, encoding: 'utf8', timeout: 10_000, maxBuffer: 64 * 1024 });
  const version = run('bao', ['version']);
  const binary = version.status === 0;
  const image = process.env.AIWG_TEST_OPENBAO_IMAGE ?? 'openbao/openbao:latest';
  const name = `aiwg-transit-test-${randomUUID()}`;
  let child: ReturnType<typeof spawn> | undefined;
  let stopped = false;
  const stop = async () => {
    if (stopped) return; stopped = true;
    if (!binary && child) run('docker', ['rm', '-f', name]);
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>(resolve => child!.once('exit', () => resolve()));
      child.kill('SIGTERM');
      const timer = setTimeout(() => child!.kill('SIGKILL'), 2000);
      try { await exited; } finally { clearTimeout(timer); }
    }
  };
  const wait = () => new Promise<void>(resolve => setTimeout(resolve, 30));
  try {
    // Inspect only local images. Docker --pull=never enforces this again at launch.
    if (!binary && (!/^openbao\/openbao:[A-Za-z0-9_.-]+$/.test(image) || run('docker', ['image', 'inspect', image]).status !== 0)) {
      ctx.skip('No bao binary or cached OpenBao image; network/image pulls prohibited.'); return;
    }
    for (const key of TRANSIT_UNSAFE_ENV) vi.stubEnv(key, undefined);
    const listener = createServer(); await new Promise<void>(resolve => listener.listen(0, '127.0.0.1', resolve));
    const port = (listener.address() as { port: number }).port; await new Promise<void>(resolve => listener.close(() => resolve()));
    const args = ['server', '-dev', '-dev-tls', `-dev-tls-cert-dir=${binary ? directory : '/tmp/dev-certs'}`,
      `-dev-listen-address=${binary ? `127.0.0.1:${port}` : '0.0.0.0:8200'}`, '-dev-root-token-id=synthetic-dev-root'];
    child = binary ? spawn('bao', args, { env, cwd: directory, timeout: 60_000, stdio: 'ignore' })
      : spawn('docker', ['run', '--rm', '--pull=never', '--name', name, '--user', `${process.getuid!()}:${process.getgid!()}`, '-e', 'HOME=/tmp',
        '--cap-drop=ALL', '--security-opt=no-new-privileges', '-p', `127.0.0.1:${port}:8200`, '-v', `${directory}:/tmp/dev-certs`, image, ...args],
      { env, cwd: directory, timeout: 60_000, stdio: 'ignore' });
    let ca: Buffer | undefined;
    const startupDeadline = Date.now() + 15_000;
    while (!ca && Date.now() < startupDeadline) {
      for (const file of await readdir(directory)) if (file.endsWith('.pem')) {
        const bytes = await readFile(join(directory, file));
        try { if (new X509Certificate(bytes).ca) ca = bytes; } catch { /* Dev private-key files are not certificates. */ }
      }
      if (child.exitCode !== null) throw new Error('Isolated OpenBao dev startup failed');
      if (!ca) await wait();
    }
    if (!ca) throw new Error('Isolated dev TLS CA unavailable');
    const origin = `https://127.0.0.1:${port}`;
    const admin = signingOpenBaoTransport(origin, ca);
    const request = async (path: string, method: string, body?: object) => {
      const reply = await admin.request(path, { method, headers: { 'X-Vault-Token': 'synthetic-dev-root', 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined, deadline: Date.now() + 2000 });
      if (![200, 204].includes(reply.status)) throw new Error('Isolated dev setup refused');
      return reply.json;
    };
    // Startup readiness uses the exact key endpoint, never sys/health.
    while (true) {
      try { await admin.request('/v1/transit/keys/ledger', { method: 'GET', headers: { 'X-Vault-Token': 'synthetic-dev-root' }, deadline: Date.now() + 500 }); break; }
      catch { if (Date.now() >= startupDeadline) throw new Error('Isolated dev listener unavailable'); await wait(); }
    }
    try {
      await request('/v1/sys/mounts/transit', 'POST', { type: 'transit' });
      await request('/v1/transit/keys/ledger', 'POST', { type: 'ed25519', derived: false, exportable: false, allow_plaintext_backup: false });
      await request('/v1/sys/auth/approle', 'POST', { type: 'approle' });
      await request('/v1/sys/policies/acl/transit-test', 'PUT', { policy: 'path "transit/keys/ledger" { capabilities = ["read"] }\npath "transit/sign/ledger" { capabilities = ["update"] }\npath "auth/token/revoke-self" { capabilities = ["update"] }' });
      await request('/v1/auth/approle/role/transit-test', 'POST', { token_policies: ['transit-test'], token_ttl: 60, token_max_ttl: 60, secret_id_num_uses: 5 });
      const role = (await request('/v1/auth/approle/role/transit-test/role-id', 'GET')).data.role_id;
      const secret = (await request('/v1/auth/approle/role/transit-test/secret-id', 'POST', {})).data.secret_id;
      const borrowed = (await request('/v1/auth/token/create', 'POST', { policies: ['transit-test'], ttl: '60s' })).auth.client_token;
      const tokenFile = join(directory, 'borrowed-token'); await writeFile(tokenFile, borrowed, { mode: 0o600 });
      const metadata = (await request('/v1/transit/keys/ledger', 'GET')).data;
      const publicSpkiDer = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(metadata.keys['1'].public_key, 'base64')]).toString('base64');
      const observed = binary ? version.stdout.trim() : run('docker', ['exec', name, 'bao', 'version']).stdout.trim();
      // Public server/client versions only; never print setup replies or credentials.
      console.info(`OpenBao dev test: ${observed}; client ${process.version}`);
      const proofs: Array<{ type: string; payload: Buffer; signature: string }> = [];
      const ledgers: EffectLedger[] = [];
      const common = { id: 'real-transit', kind: 'transit', interaction: 'none', qualification: null, escrowLocations: [],
        origin, caFile: join(directory, 'ca.pem'), mount: 'transit', key: 'ledger', keyVersion: 1, publicSpkiDer } as const;
      const policyEvidence = { digest: `sha256:${'1'.repeat(64)}` };
      for (const method of ['approle', 'token-file'] as const) {
        const provider = { ...common, escrowLocations: [], auth: method === 'approle'
          ? { method, mount: 'approle', role: 'transit-test', roleIdRef: 'role', secretIdRef: 'secret', maxTtlSeconds: 60, secretIdUseBudget: 5, policyEvidence }
          : { method, inputRef: 'token', policyEvidence } } as TransitProvider;
        const signerProvider = transitSignerProvider(provider, { env: {}, readCa: async () => ca!,
          readInput: async ref => ref === 'role' ? role : ref === 'secret' ? secret : readFile(tokenFile, 'utf8') });
        const ledger = new EffectLedger({ projectDir: join(directory, method), scope, writer: 'real-transit', signerProvider, sink: memoryCheckpointSink() });
        await initLedgerKeyring(ledger); await recordIntent(ledger, comment()); await writeCheckpoint(ledger); ledgers.push(ledger);
        const handle = await signerProvider.load();
        try {
          const type = 'application/vnd.aiwg.authorization-approval.v1+json';
          const payload = Buffer.from(canonicalJson({ schemaVersion: 'aiwg.authorization-approval.v1',
            grantDigest: `sha256:${'1'.repeat(64)}`, routineKeyId: handle.keyid,
            workspaceDigest: sha256Digest(join(directory, method)), nonce: randomBytes(32).toString('base64'), signedAt: new Date().toISOString() }));
          proofs.push({ type, payload, signature: await signVerifiedPae(handle, type, payload, handle) });
        } finally { await handle.dispose(); }
        expect(await readFile(tokenFile, 'utf8')).toBe(borrowed);
      }
      await stop();
      for (const ledger of ledgers) expect((await verifyLedger(ledger)).ok).toBe(true);
      for (const proof of proofs) expect(verify(null, dssePae(proof.type, proof.payload),
        { key: Buffer.from(publicSpkiDer, 'base64'), format: 'der', type: 'spki' }, Buffer.from(proof.signature, 'base64'))).toBe(true);
      expect(proofs).toHaveLength(2);
    } finally { admin.dispose(); }
  } finally { await stop(); vi.unstubAllEnvs(); await rm(directory, { recursive: true, force: true }); }
}, 60_000);
