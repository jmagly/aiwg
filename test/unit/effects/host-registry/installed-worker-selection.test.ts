// Installed worker qualification signs through protected host metadata in the unshipped account harness.
import { it, expect } from 'vitest';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { doctorWorkerCliFixture } from '../../../helpers/doctor-worker-cli.js';
import { TRANSIT_UNSAFE_ENV } from '../../../../src/effects/transit-signer.js';
import { validateRegistry } from '../../../../src/effects/host-registry/schema.mjs';
it('E4 installed worker qualification uses real registry selection and host generation checks', async () => {
  const f = await doctorWorkerCliFixture(true);
  try {
    const result = await f.run(['doctor', '--probe-workers', '--qualify', '--yes', '--json']);
    expect(result.code, result.stdout + result.stderr).toBe(0);
    const stored = JSON.parse(await readFile(join(f.config, 'worker-installations.json'), 'utf8'));
    expect(stored.registrations[0].signature).toBeDefined();
    const registry = JSON.parse(await readFile(join(f.config, 'security/key-registry.json'), 'utf8'));
    expect(registry.projects).toHaveLength(1);
    expect(registry.projects[0].workspace.path).toBe(f.project);
    expect(registry.providers[0].kind).toBe('file');
  } finally { await rm(f.root, { recursive: true, force: true }); }
}, 90000);
it('E4 .mjs installed worker qualification refuses an unqualified exported source before saving a signature', async () => {
  const f = await doctorWorkerCliFixture(true);
  try {
    const registryPath = join(f.config, 'security/key-registry.json');
    await f.run(['effect', 'keys', 'status', '--workspace', f.project, '--json']);
    const registry = JSON.parse(await readFile(registryPath, 'utf8'));
    const old = registry.providers[0];
    // Simulate a protected but not qualified host descriptor; no live endpoint or credential exists.
    registry.providers[0] = { id: old.id, publicSpkiDer: old.publicSpkiDer, interaction: 'none', qualification: null, escrowLocations: [],
      kind: 'vault-kv-v2', encoding: 'pkcs8-base64', origin: 'https://source.example', caFile: join(f.root, 'must-not-read-ca'),
      mount: 'signing', path: 'fixture/key', field: 'private', kvVersion: 1,
      auth: { method: 'token-file', inputRef: 'fixture-token', policyEvidence: { digest: `sha256:${'1'.repeat(64)}` } } };
    registry.credentialInputs.push({ id: 'fixture-token', kind: 'private-file', path: join(f.root, 'must-not-read-token') });
    registry.jevRefusals.push({ kind: 'kv-path', origin: 'https://source.example', mount: 'signing', path: 'fixture/key' });
    expect(() => validateRegistry(registry)).not.toThrow();
    for (const name of TRANSIT_UNSAFE_ENV) delete f.env[name];
    const before = JSON.stringify(registry) + '\n'; await writeFile(registryPath, before, { mode: 0o600 });
    const result = await f.run(['doctor', '--probe-workers', '--qualify', '--yes', '--json']);
    expect(result.code).not.toBe(0);
    expect(await readFile(registryPath, 'utf8')).toBe(before);
    const stored = await readFile(join(f.config, 'worker-installations.json'), 'utf8').then(JSON.parse, () => ({ registrations: [] }));
    expect(stored.registrations.some((record: any) => record.signature)).toBe(false);
  } finally { await rm(f.root, { recursive: true, force: true }); }
}, 90000);
