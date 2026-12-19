// Public registry and retained keyring identities enforce approval separation across projects.
import { createPublicKey } from 'node:crypto';
import { sha256 } from '../../../../src/security/artifact-trust.js';
import { join } from 'node:path';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { strictEnrollmentFixture } from '../../../fixtures/effects/strict-enrollment.js';
import { authorizationRoot } from '../../../fixtures/effects/authorization-trust.js';
import { createGenesisKeyring, rotateKeyring } from '../../../../src/effects/keyring.js';
import { LedgerSigningKey } from '../../../../src/effects/keys.js';
import { testKey } from '../helpers.js';
import { assertStrictKeySeparation, assertIssuingRoutineSeparation } from '../../../../src/effects/host-registry/strict-key-separation.js';
import { validateRegistry } from '../../../../src/effects/host-registry/schema.mjs';
import { prepareEnrollment } from '../../../../src/effects/host-registry/enrollment.js';
import { parseRegistryArgs } from '../../../../src/effects/host-registry/arguments.js';
let h: Awaited<ReturnType<typeof strictEnrollmentFixture>>;
beforeEach(async () => { h = await strictEnrollmentFixture(authorizationRoot(['standard', 'break-glass'], 'approval')); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg')); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); h.cleanup(); });
const approval = () => h.registry.providers.find(provider => provider.id === 'approval')!;
it('refuses another project routine source during enrollment and whole-registry validation', async () => {
  const other = structuredClone(h.registry.projects[0]); other.id = 'other'; other.workspace.path = join(h.home, 'other'); other.workspace.inode = '99999';
  other.artifactRoot = other.workspace; other.routine = { custom: { providerRef: 'approval' } }; h.registry.projects.push(other);
  expect(() => assertStrictKeySeparation(h.registry, approval(), 'standard', h.root)).toThrow('DISTINCT_APPROVAL_KEY_REQUIRED');
  h.save(); await expect(h.prepare()).rejects.toThrow('DISTINCT_APPROVAL_KEY_REQUIRED');
  const project = h.registry.projects[0]; project.approvalPolicy = 'strict-independent';
  project.approvals = [{ principal: 'operator@example.test', tier: 'standard', providerRef: 'approval', publicSpkiDer: approval().publicSpkiDer, delegationIds: ['operator-standard'], mode: 'independent' }];
  project.formatFloors.forEach(floor => Object.assign(floor, { minimumGrantVersion: 3, minimumBundleVersion: 2, v3RecordVersion: 2 }));
  expect(() => validateRegistry(h.registry)).toThrow('REGISTRY_SEMANTIC_INVALID');
});
it('refuses a retired routine key retained in the ledger keyring', async () => {
  const keyringPath = h.ledger.paths().keyring;
  const genesis = createGenesisKeyring(h.ledger.scope, h.approvalKey, new Date(Date.now() - 2000).toISOString());
  const ring = await rotateKeyring(genesis, h.approvalKey, h.routineKey, new Date(Date.now() - 1000).toISOString());
  writeFileSync(keyringPath, JSON.stringify(ring), { mode: 0o600 });
  await expect(h.prepare()).rejects.toThrow('DISTINCT_APPROVAL_KEY_REQUIRED');
});
it('refuses an unbound historical provider that has approval key bytes', () => {
  h.registry.providers.push({ ...approval(), id: 'retired-routine-source' });
  expect(() => assertStrictKeySeparation(h.registry, approval(), 'standard', h.root)).toThrow('DISTINCT_APPROVAL_KEY_REQUIRED');
});
it('refuses emergency reuse of an ordinary key at enrollment and in the whole registry', async () => {
  await h.enroll();
  const args = await h.args(); args[args.indexOf('--tier') + 1] = 'break-glass';
  await expect(prepareEnrollment(parseRegistryArgs(args))).rejects.toThrow('DISTINCT_BREAK_GLASS_KEY_REQUIRED');
  const project = (await import('../../../../src/effects/host-registry/store.mjs')).readRegistry;
  const registry = (await project()).registry;
  registry.projects[0].approvals.push({ ...registry.projects[0].approvals[0], tier: 'break-glass' });
  expect(() => validateRegistry(registry)).toThrow('REGISTRY_SEMANTIC_INVALID');
});
it('refuses an ordinary approval reusing a historical emergency key', () => {
  h.registry.projects[0].retiredApprovals.push({ principal: 'old-emergency', tier: 'break-glass', providerRef: 'approval', publicSpkiDer: approval().publicSpkiDer,
    delegationIds: ['old'], mode: 'independent', retiredAt: new Date().toISOString() });
  expect(() => assertStrictKeySeparation(h.registry, approval(), 'standard', h.root)).toThrow('DISTINCT_BREAK_GLASS_KEY_REQUIRED');
});
it('refuses emergency reuse of the root key', () => {
  const rootProvider = { ...approval(), publicSpkiDer: new LedgerSigningKey(testKey('trust-root')).publicKey };
  expect(() => assertStrictKeySeparation(h.registry, rootProvider, 'break-glass', h.root)).toThrow('DISTINCT_BREAK_GLASS_KEY_REQUIRED');
});
it('strict enrollment refuses an approval principal that is also a root member', async () => {
  h.cleanup(); const root = authorizationRoot(['break-glass'], 'approval'); root.signed.root.keyIds.push('operator@example.test');
  h = await strictEnrollmentFixture(root); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg'));
  const args = await h.args(); args[args.indexOf('--tier') + 1] = 'break-glass';
  await expect(prepareEnrollment(parseRegistryArgs(args))).rejects.toThrow('DISTINCT_BREAK_GLASS_KEY_REQUIRED');
});
it('whole-registry validation refuses an emergency key equal to an accepted root snapshot', () => {
  const publicSpkiDer = new LedgerSigningKey(testKey('trust-root')).publicKey;
  h.registry.providers.push({ ...approval(), id: 'emergency-root', publicSpkiDer });
  h.registry.projects[0].approvals.push({ principal: 'root', tier: 'break-glass', providerRef: 'emergency-root', publicSpkiDer,
    delegationIds: ['root-emergency'], mode: 'independent' });
  expect(() => validateRegistry(h.registry)).toThrow('REGISTRY_SEMANTIC_INVALID');
});
it.each(['minimumGrantVersion', 'minimumBundleVersion', 'v3RecordVersion'] as const)('schema refuses strict policy with a lowered %s', async field => {
  await h.enroll();
  const { readRegistry } = await import('../../../../src/effects/host-registry/store.mjs');
  const registry = (await readRegistry()).registry; registry.projects[0].formatFloors[0][field] = 1;
  expect(() => validateRegistry(registry)).toThrow('REGISTRY_SEMANTIC_INVALID');
});
it('schema refuses strict policy missing a subsystem floor', async () => {
  await h.enroll(); const { readRegistry } = await import('../../../../src/effects/host-registry/store.mjs');
  const registry = (await readRegistry()).registry; registry.projects[0].formatFloors.pop();
  expect(() => validateRegistry(registry)).toThrow('REGISTRY_SEMANTIC_INVALID');
});

it('whole-registry reads ignore mutable routine history while enrollment still refuses reuse', async () => {
  const project = h.registry.projects[0]; project.approvalPolicy = 'strict-independent';
  project.approvals = [{ principal: 'operator@example.test', tier: 'standard', providerRef: 'approval', publicSpkiDer: approval().publicSpkiDer,
    delegationIds: ['operator-standard'], mode: 'independent' }];
  project.formatFloors.forEach(floor => Object.assign(floor, { minimumGrantVersion: 3, minimumBundleVersion: 2, v3RecordVersion: 2 }));
  chmodSync(h.ledger.paths().keyring, 0o644); // Public retained identities do not require private-key file modes.
  expect(() => validateRegistry(h.registry)).not.toThrow();
  const genesis = createGenesisKeyring(h.ledger.scope, h.approvalKey, new Date(Date.now() - 2000).toISOString());
  const ring = await rotateKeyring(genesis, h.approvalKey, h.routineKey, new Date(Date.now() - 1000).toISOString());
  writeFileSync(h.ledger.paths().keyring, JSON.stringify(ring), { mode: 0o600 });
  expect(() => validateRegistry(h.registry)).not.toThrow();
  expect(() => assertStrictKeySeparation(h.registry, approval(), 'standard', h.root)).toThrow('DISTINCT_APPROVAL_KEY_REQUIRED');
});

it('root collision compares DER fingerprints even when the accepted root uses PEM', () => {
  const publicSpkiDer = new LedgerSigningKey(testKey('trust-root')).publicKey;
  h.registry.providers.push({ ...approval(), id: 'emergency-root', publicSpkiDer });
  h.registry.projects[0].approvals.push({ principal: 'root', tier: 'break-glass', providerRef: 'emergency-root', publicSpkiDer,
    delegationIds: ['root-emergency'], mode: 'independent' });
  const root = structuredClone(h.root);
  root.signed.identities.find(identity => identity.id === 'root')!.publicKey = createPublicKey(testKey('trust-root')).export({ type: 'spki', format: 'pem' }).toString();
  const bytes = Buffer.from(JSON.stringify(root)), fingerprint = sha256(bytes);
  h.registry.projects[0].acceptedRoot!.rootSha256 = fingerprint;
  writeFileSync(join(h.security, 'roots', `${fingerprint}.json`), bytes, { mode: 0o600 });
  expect(() => validateRegistry(h.registry)).toThrow('REGISTRY_SEMANTIC_INVALID');
});
it('independent routine collisions refuse even while a project retains legacy policy', () => {
  const project = h.registry.projects[0], routine = h.registry.providers[0];
  project.approvals.push({ principal: 'routine', tier: 'standard', providerRef: routine.id, publicSpkiDer: routine.publicSpkiDer,
    delegationIds: ['operator-standard'], mode: 'independent' });
  expect(() => validateRegistry(h.registry)).toThrow('REGISTRY_SEMANTIC_INVALID');
});
it('legacy-bound approval/routine collisions remain valid even as retained strict history', async () => {
  await h.enroll();
  const { readRegistry } = await import('../../../../src/effects/host-registry/store.mjs');
  const registry = (await readRegistry()).registry, routine = registry.providers[0];
  registry.projects[0].retiredApprovals.push({ principal: 'legacy', tier: 'break-glass', providerRef: routine.id,
    publicSpkiDer: routine.publicSpkiDer, delegationIds: ['operator-standard'], mode: 'legacy-bound', retiredAt: new Date().toISOString() });
  expect(() => validateRegistry(registry)).not.toThrow();
});

it('issuance also refuses a later project whose readable keyring history holds the approval key, and skips a damaged one', async () => {
  const subsystem = h.ledger.scope.subsystem;
  const later = (name: string, body: string) => {
    const other = structuredClone(h.registry.projects[0]), root = join(h.home, name);
    mkdirSync(join(root, 'effects', subsystem), { recursive: true, mode: 0o700 });
    writeFileSync(join(root, 'effects', subsystem, 'keyring.json'), body, { mode: 0o600 });
    other.id = name; other.artifactRoot = { ...other.artifactRoot, path: root };
    return other;
  };
  const genesis = createGenesisKeyring(h.ledger.scope, h.approvalKey, new Date(Date.now() - 2000).toISOString());
  const ring = await rotateKeyring(genesis, h.approvalKey, h.routineKey, new Date(Date.now() - 1000).toISOString());
  const own = h.registry.projects[0], damaged = later('damaged', '{not json'), reused = later('reused', JSON.stringify(ring));
  expect(() => assertIssuingRoutineSeparation(own, approval().publicSpkiDer, [own, damaged])).not.toThrow();
  expect(() => assertIssuingRoutineSeparation(own, approval().publicSpkiDer, [own, damaged, reused])).toThrow('DISTINCT_APPROVAL_KEY_REQUIRED');
});

it('issuance refuses its own retired routine approval key without scanning other projects', async () => {
  const genesis = createGenesisKeyring(h.ledger.scope, h.approvalKey, new Date(Date.now() - 2000).toISOString());
  const ring = await rotateKeyring(genesis, h.approvalKey, h.routineKey, new Date(Date.now() - 1000).toISOString());
  writeFileSync(h.ledger.paths().keyring, JSON.stringify(ring), { mode: 0o600 });
  expect(() => assertIssuingRoutineSeparation(h.registry.projects[0], approval().publicSpkiDer)).toThrow('DISTINCT_APPROVAL_KEY_REQUIRED');
});
