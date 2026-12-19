// T01: software, child-owned plugin and built-in transit wrapper share exact-byte vectors.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { LedgerSigningKey, signVerifiedBytes, signVerifiedPae } from '../../../src/effects/keys.js';
import { processSignerProvider } from '../../../src/effects/process-signer.js';
import { TRANSIT_UNSAFE_ENV } from '../../../src/effects/transit-signer.js';
import { transitHttpsFixture } from '../../fixtures/effects/transit-https.js';
import { processFixture, fileDigest } from '../../unit/effects/process-signer-helpers.js';
import { dssePae } from '../../../src/security/artifact-trust.js';
let fixture: ReturnType<typeof processFixture>;
beforeEach(() => { fixture = processFixture(); for (const key of TRANSIT_UNSAFE_ENV) vi.stubEnv(key, undefined); });
afterEach(() => { fixture.cleanup(); vi.unstubAllEnvs(); });
function copyClosure(source: string, paths = new Set<string>()) {
  if (paths.has(source)) return paths;
  paths.add(source);
  const target = join(fixture.directory, 'built', relative(resolve('dist/src'), source));
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 }); copyFileSync(source, target); chmodSync(target, 0o600);
  const text = readFileSync(source, 'utf8');
  for (const match of text.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) copyClosure(resolve(dirname(source), match[1]), paths);
  return paths;
}
it.each(['software', 'plugin', 'transit-wrapper'])('T01 %s exact binary and PAE, offline verification, and cap enforcement', async kind => {
  const server = kind === 'transit-wrapper' ? await transitHttpsFixture() : undefined;
  const software = new LedgerSigningKey(generateKeyPairSync('ed25519').privateKey);
  let provider = fixture.provider();
  if (server) {
    const wrapper = join(fixture.directory, 'transit-signer-plugin.mjs');
    copyFileSync(resolve('test/fixtures/effects/transit-signer-plugin.mjs'), wrapper); chmodSync(wrapper, 0o600);
    const config = join(fixture.directory, 'transit.json');
    writeFileSync(config, JSON.stringify({ provider: server.provider, ca: server.ca.toString(), syntheticInputs: {
      'role-id': 'synthetic-role-id', 'secret-id': 'synthetic-secret-id',
    } }), { mode: 0o600 });
    const copied = [...copyClosure(resolve('dist/src/effects/transit-signer.js'))].map(source => join(fixture.directory, 'built', relative(resolve('dist/src'), source)));
    const tool = { ...fixture.tool, dependencies: [wrapper, config, ...copied].map(path => ({ path, digest: fileDigest(path) })) };
    provider = processSignerProvider({ ...fixture.record(), publicSpkiDer: server.provider.publicSpkiDer,
      args: [wrapper, join(fixture.directory, 'built/effects/transit-signer.js'), config] }, { tool });
  }
  try {
    for (const bytes of [Buffer.alloc(0), Buffer.from([0, 1, 255, 13, 10]), Buffer.from('é雪\0\n'), Buffer.alloc(1024, 173)]) {
      const signer = kind === 'software' ? { ...software, keyid: software.keyid, publicKey: software.publicKey, algorithm: software.algorithm,
        interaction: software.interaction, maxMessageBytes: 1024, sign: software.sign.bind(software), dispose: software.dispose.bind(software) } : await provider.load();
      try {
        const signature = await signVerifiedBytes(signer, bytes, signer);
        const key = createPublicKey({ key: Buffer.from(signer.publicKey, 'base64'), type: 'spki', format: 'der' });
        expect(verify(null, bytes, key, Buffer.from(signature, 'base64'))).toBe(true);
        if (kind === 'software') expect(signature).toBe(Buffer.from(await software.sign(bytes)).toString('base64'));
      } finally { await signer.dispose(); }
    }
    const signer = kind === 'software' ? software : await provider.load();
    try {
      const bytes = Buffer.from('PAE\0é'), purpose = 'application/vnd.aiwg.approval.v1+json';
      const signature = await signVerifiedPae(signer, purpose, bytes, signer);
      expect(verify(null, dssePae(purpose, bytes), createPublicKey({ key: Buffer.from(signer.publicKey, 'base64'), type: 'spki', format: 'der' }), Buffer.from(signature, 'base64'))).toBe(true);
    } finally { await signer.dispose(); }
    if (kind === 'software') {
      const dispatch = vi.fn(software.sign.bind(software));
      await expect(signVerifiedBytes({ keyid: software.keyid, publicKey: software.publicKey, algorithm: 'ed25519', interaction: 'none',
        maxMessageBytes: 1024, sign: dispatch, dispose: software.dispose.bind(software) }, Buffer.alloc(1025), software)).rejects.toThrow('limit');
      expect(dispatch).not.toHaveBeenCalled();
    } else {
      const capped = await provider.load();
      try { await expect(capped.sign(Buffer.alloc(1025))).rejects.toThrow('MESSAGE_TOO_LARGE'); }
      finally { await capped.dispose(); }
    }
    if (server) { expect(server.inputs).toHaveLength(5); expect(server.operations.filter(op => op.endsWith('revoke-self'))).toHaveLength(6); await server.stop(); }
  } finally { await server?.close(); }
}, 30000);
