// Host-owned local launches require the accepted strict tuple as well as a portable proof.
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writerInventoryOS } from '../../../src/effects/host-registry/writer-inventory.js';
import { authoringFixture, type AuthoringFixture } from '../../fixtures/effects/authorization-trust-authoring.js';
import { installAuthorizationRoot } from '../../fixtures/effects/authorization-trust.js';
import { strictAt, strictBundleFixture, fixtureStatement, fixtureReplace } from '../../fixtures/effects/strict-approval.js';
import { canonicalJson, sha256 } from '../../../src/security/artifact-trust.js';
import { payloadDigest } from '../../../src/effects/identity.js';
import { checkWorkerAuthorization } from '../../../src/serve/worker-authorization.js';
import { validateWorkerLaunchAuthorization } from '../../../tools/ralph-external/lib/worker-authorization.mjs';
import { verifyAuthorizationBundle } from '../../../src/effects/authorization-bundle-verifier.js';
import { prepareEnrollment } from '../../../src/effects/host-registry/enrollment.js';
import { parseRegistryArgs } from '../../../src/effects/host-registry/arguments.js';
import { commitOperation, objectDigest } from '../../../src/effects/host-registry/operation.js';
import { initLedgerKeyring, openEffectLedger } from '../../../src/effects/ledger.js';
import { staticKeyProvider } from '../../../src/effects/keys.js';
import { testKey } from '../effects/helpers.js';
import type { AuthorizationGrantV3 } from '../../../src/effects/authorization-grant.js';

let h: AuthoringFixture;
beforeEach(() => {
  vi.spyOn(writerInventoryOS, 'pids').mockReturnValue([]);
  h = authoringFixture(); vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
  vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg'));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); h.cleanup(); });
async function fixture() {
  const bundle = await strictBundleFixture(h.workspace), grant = fixtureStatement(bundle).predicate.authorizationGrant as AuthorizationGrantV3;
  await installAuthorizationRoot(h.workspace, bundle.trustRoot, strictAt);
  const legacyProject = h.registry.projects[0];
  Object.assign(legacyProject, { tenant: bundle.keyring.scope.tenant, project: bundle.keyring.scope.project });
  const routine = h.registry.providers[0]; if (routine.kind !== 'file') throw new Error('software fixture required');
  writeFileSync(routine.path, testKey('a').export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  writeFileSync(join(h.workspace, '.aiwg/aiwg.config'), JSON.stringify({ effects: { tenant: legacyProject.tenant, project: legacyProject.project,
    keyProvider: { type: 'registered', ref: routine.id } } }), { mode: 0o600 });
  const publicSpkiDer = (bundle.trustRoot.signed.identities.find(identity => identity.id === grant.signer.principal) as { publicKey: string }).publicKey;
  h.registry.providers.push({ ...h.registry.providers[0], id: 'approval', publicSpkiDer, path: h.file('approval.pem') });
  writeFileSync(h.file('approval.pem'), testKey('approval').export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  legacyProject.acceptedRoot = { rootSha256: sha256(readFileSync(join(h.workspace, '.aiwg/security/artifact-trust-root.json'))), version: bundle.rootVersion };
  legacyProject.acceptedStateDigest = payloadDigest(readFileSync(join(h.workspace, '.aiwg/security/artifact-trust-state.json'))); h.save();
  for (const [directory, name, source] of [
    ['roots', legacyProject.acceptedRoot.rootSha256, 'artifact-trust-root.json'],
    ['states', legacyProject.acceptedStateDigest.slice(7), 'artifact-trust-state.json'],
  ]) {
    mkdirSync(join(h.security, directory), { mode: 0o700 });
    writeFileSync(join(h.security, directory, `${name}.json`), readFileSync(join(h.workspace, '.aiwg/security', source)), { mode: 0o600 });
  }
  await initLedgerKeyring(openEffectLedger({ projectDir: h.workspace, scope: { ...bundle.keyring.scope, subsystem: 'custom' },
    writer: 'cli', keyProvider: staticKeyProvider(testKey('a')) }));
  const prepared = await prepareEnrollment(parseRegistryArgs(['--workspace', h.workspace, '--principal', grant.signer.principal,
    '--tier', grant.tier, '--approval-ref', 'approval', '--delegation', grant.delegationRef, '--enable-strict',
    '--all-writers-upgraded', '--expected-registry-digest', payloadDigest(readFileSync(h.registryFile))]));
  await commitOperation(prepared, { method: 'terminal', planDigest: objectDigest(prepared.plan), receiptEffectIds: [], at: strictAt });
  unlinkSync(h.file('approval.pem'));
  Object.assign(h.registry, JSON.parse(readFileSync(h.registryFile, 'utf8')));
  const project = h.registry.projects[0];
  const input = { cwd: h.workspace, authorizationBundle: h.file('bundle.json'), authorizationTrustRoot: h.file('root.json') };
  const save = () => { writeFileSync(input.authorizationBundle, canonicalJson(bundle)); writeFileSync(input.authorizationTrustRoot, canonicalJson(bundle.trustRoot)); };
  save(); return { bundle, project, input, save };
}

it('accepts a mixed-prefix strict bundle in TS and the mjs launcher with live host authority', async () => {
  const f = await fixture();
  expect((await checkWorkerAuthorization(f.input, undefined, strictAt))?.bundleDigest).toMatch(/^sha256:/);
  const options = { ...f.input };
  await validateWorkerLaunchAuthorization(options, { cwd: h.workspace }, strictAt);
  expect(options).toHaveProperty('verifiedAuthorization.bundleDigest');
  expect(verifyAuthorizationBundle(f.bundle, f.bundle.trustRoot, strictAt,
    { approvalPolicy: 'strict-independent', workspace: h.workspace }).status).toBe('verified');
  expect(verifyAuthorizationBundle(f.bundle, f.bundle.trustRoot, strictAt).reason).toBe('VERIFIER_STRICT_POLICY_REQUIRED');
});

it.each(['principal', 'tier', 'delegation', 'key'] as const)('refuses strict bundle launch after the host %s tuple changes', async field => {
  const f = await fixture(), tuple = f.project.approvals[0];
  if (field === 'principal') tuple.principal = 'other';
  if (field === 'tier') tuple.tier = 'administrative';
  if (field === 'delegation') tuple.delegationIds = ['other'];
  if (field === 'key') {
    const { LedgerSigningKey } = await import('../../../src/effects/keys.js');
    tuple.publicSpkiDer = new LedgerSigningKey(testKey('other-approval')).publicKey;
    h.registry.providers.find(provider => provider.id === 'approval')!.publicSpkiDer = tuple.publicSpkiDer;
  }
  h.save();
  await expect(checkWorkerAuthorization(f.input, undefined, strictAt)).rejects.toThrow(/HOST_APPROVAL_/);
  await expect(validateWorkerLaunchAuthorization(f.input, { cwd: h.workspace }, strictAt)).rejects.toThrow(/HOST_APPROVAL_/);
});

it('refuses a valid bundled root that differs from the live accepted root', async () => {
  const f = await fixture();
  f.bundle.trustRoot.signed.policy.maxFreezeSeconds++;
  const { signedRoot } = await import('../../fixtures/effects/authorization-trust.js'); signedRoot(f.bundle.trustRoot); f.save();
  expect(verifyAuthorizationBundle(f.bundle, f.bundle.trustRoot, strictAt,
    { approvalPolicy: 'strict-independent', workspace: h.workspace }).status).toBe('verified');
  await expect(checkWorkerAuthorization(f.input, undefined, strictAt)).rejects.toThrow('HOST_ROOT_MISMATCH');
});

it('refuses an otherwise valid v2 legacy positive under the strict host floor', async () => {
  const f = await fixture();
  // The historical first record is still a valid v2 grant: selecting it cannot revive authority.
  f.bundle.grantRecordHash = f.bundle.inclusion.segments[0].lines[0].recordHash;
  f.bundle.schemaVersion = 'aiwg.authorization-bundle.v1';
  f.bundle.inclusion.segments[0].lines.pop();
  const { fixtureCheckpoint } = await import('../../fixtures/effects/strict-approval.js'); fixtureCheckpoint(f.bundle); f.save();
  await expect(checkWorkerAuthorization(f.input, undefined, strictAt)).rejects.toThrow('STRICT_APPROVAL_PROOF_REQUIRED');
  await expect(validateWorkerLaunchAuthorization(f.input, { cwd: h.workspace }, strictAt)).rejects.toThrow('STRICT_APPROVAL_PROOF_REQUIRED');
});

it('rejects an approval proof mutation while the outer record remains cryptographically valid', async () => {
  const f = await fixture(), statement = fixtureStatement(f.bundle);
  (statement.predicate.authorizationGrant as AuthorizationGrantV3).approvalProof.signatures[0].sig = Buffer.alloc(64).toString('base64');
  fixtureReplace(f.bundle, statement); f.save();
  await expect(checkWorkerAuthorization(f.input, undefined, strictAt)).rejects.toThrow('SIGNER_OUTSIDE_SCOPE');
});
