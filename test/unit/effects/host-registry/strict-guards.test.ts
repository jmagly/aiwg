// Targeted strict guard controls keep transaction, enrollment, and recovery checks independently observable.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { strictEnrollmentFixture } from '../../../fixtures/effects/strict-enrollment.js';
import { signedRoot } from '../../../fixtures/effects/authorization-trust.js';
import { testKey } from '../helpers.js';
import { LedgerSigningKey } from '../../../../src/effects/keys.js';
import { createGenesisKeyring } from '../../../../src/effects/keyring.js';
import * as trustAuthoring from '../../../../src/security/trust-authoring.js';
import { sha256 } from '../../../../src/security/artifact-trust.js';
import { prepareEnrollment } from '../../../../src/effects/host-registry/enrollment.js';
import { parseRegistryArgs } from '../../../../src/effects/host-registry/arguments.js';
import { commitOperation, objectDigest, sealOperation } from '../../../../src/effects/host-registry/operation.js';
import { authorizeOperation } from '../../../../src/effects/host-registry/authorize.js';
import { resumeHostOperation } from '../../../../src/effects/host-registry/recovery.js';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { digest } from '../../../../src/effects/host-registry/files.mjs';
let h: Awaited<ReturnType<typeof strictEnrollmentFixture>>;
beforeEach(async () => { h = await strictEnrollmentFixture(); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg')); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); h.cleanup(); });
const authorization = (plan: any) => ({ method: 'terminal' as const, planDigest: objectDigest(plan), receiptEffectIds: [], at: new Date().toISOString() });

it('TX23 refuses a policy-only downgrade with unchanged strict floors', async () => {
  await h.enroll();
  const prepared = await h.prepare();
  const floors = structuredClone(prepared.project.formatFloors);
  prepared.project.approvalPolicy = 'legacy-bound';
  sealOperation(prepared); prepared.recheck = async () => {}; prepared.beforeCommit = undefined;
  expect(prepared.project.formatFloors).toEqual(floors);
  await expect(commitOperation(prepared, authorization(prepared.plan))).rejects.toMatchObject({ code: 'REGISTRY_FLOOR_DOWNGRADE' });
});

it('E88 refuses rebinding an existing strict principal to a different approval key', async () => {
  await h.enroll();
  const replacement = new LedgerSigningKey(testKey('b'));
  const provider = { ...h.registry.providers[1], id: 'replacement', publicSpkiDer: replacement.publicKey };
  h.registry = (await import('../../../../src/effects/host-registry/store.mjs').then(module => module.readRegistry())).registry;
  h.registry.providers.push(provider);
  Object.assign(h.registry.projects[0].approvals[0], { providerRef: provider.id, publicSpkiDer: provider.publicSpkiDer });
  writeFileSync(h.registryFile, JSON.stringify(h.registry), { mode: 0o600 });
  await expect(h.prepare()).rejects.toThrow('APPROVAL_IDENTITY_REBIND_REFUSED');
});

it('H40 refuses an otherwise valid genesis keyring outside the registered routine authority', async () => {
  const ring = createGenesisKeyring(h.ledger.scope, new LedgerSigningKey(testKey('b')), h.ledger.now());
  writeFileSync(h.ledger.paths().keyring, JSON.stringify(ring), { mode: 0o600 });
  await expect(h.prepare()).rejects.toThrow('STRICT_APPROVAL_HISTORY_UNTRUSTED');
});

async function forward() {
  const next = structuredClone(h.root); next.signed.version++;
  next.signed.issuedAt = new Date(Date.now() - 1000).toISOString();
  const bytes = signedRoot(next), path = h.file('forward-root.json'); writeFileSync(path, bytes, { mode: 0o600 });
  return prepareEnrollment(parseRegistryArgs(await h.args(['--next-root', path, '--expected-next-root-sha256', sha256(bytes),
    '--expected-installed-root-sha256', h.registry.projects[0].acceptedRoot!.rootSha256])));
}
it.each(['authorize', 'commit'] as const)('E112-E129 rechecks the forward accepted live pair at %s', async stage => {
  const prepared = await forward();
  writeFileSync(join(h.workspace, '.aiwg/security/artifact-trust-state.json'), '{}', { mode: 0o600 });
  const run = stage === 'authorize'
    ? () => authorizeOperation(prepared, parseRegistryArgs(['--interactive']), { confirm: async () => {} })
    : () => commitOperation(prepared, authorization(prepared.plan));
  await expect(run()).rejects.toThrow('STRICT_ACCEPTED_LIVE_PAIR_MISMATCH');
  expect(existsSync(join(h.security, 'transaction.json'))).toBe(false);
});
it.each((['authorize', 'commit'] as const).flatMap(stage => (['root version', 'state digest', 'state binding'] as const).map(change => [stage, change] as const)))('E112-E129 rechecks forward %s %s', async (stage, change) => {
  const prepared = await forward();
  const state = prepared.files.find(file => file.path.endsWith('/artifact-trust-state.json'))!;
  if (change === 'root version') prepared.project.acceptedRoot!.version++;
  if (change === 'state digest') prepared.project.acceptedStateDigest = `sha256:${'a'.repeat(64)}`;
  if (change === 'state binding') {
    const value = JSON.parse(state.after!.toString()); value.rootVersion++;
    state.after = Buffer.from(JSON.stringify(value)); prepared.project.acceptedStateDigest = digest(state.after);
  }
  sealOperation(prepared);
  const run = stage === 'authorize'
    ? () => authorizeOperation(prepared, parseRegistryArgs(['--interactive']), { confirm: async () => {} })
    : () => commitOperation(prepared, authorization(prepared.plan));
  await expect(run()).rejects.toThrow(
    change === 'root version' ? 'STRICT_ROOT_MISMATCH' : change === 'state digest' ? 'STRICT_ROOT_STATE_REQUIRED' : 'STRICT_ROOT_STATE_MISMATCH');
});

it('V39 repeats strict enrollment eligibility before resuming an uncommitted transaction', async () => {
  const prepared = await h.prepare(), original = runtime.fs;
  runtime.fs = { ...original, renameSync(from: string, to: string) {
    if (to === h.registryFile) throw new Error('synthetic pre-registry failure');
    return original.renameSync(from, to);
  } };
  try { await expect(h.enroll(prepared)).rejects.toThrow('synthetic pre-registry failure'); } finally { runtime.fs = original; }
  const keyring = h.ledger.paths().keyring, changed = JSON.parse(readFileSync(keyring, 'utf8'));
  changed.keys[0].validFrom = new Date(Date.now() - 2000).toISOString();
  writeFileSync(keyring, JSON.stringify(changed), { mode: 0o600 });
  await expect(resumeHostOperation(parseRegistryArgs(['--workspace', h.workspace, '--retry', '--transaction-id', `tx-${prepared.plan.attemptId}`, '--interactive']),
    { confirm: async () => {} })).rejects.toThrow('STRICT_REAPPROVAL_SNAPSHOT_CHANGED');
});

it('E121 rechecks root-member possession after forward preparation', async () => {
  const prepared = await forward(), real = trustAuthoring.inspectionProgress;
  vi.spyOn(trustAuthoring, 'inspectionProgress').mockImplementation((root, prior) => ({ ...real(root, prior), missingPossession: ['new-root-member'] }));
  await expect(prepared.recheck()).rejects.toThrow('ROOT_MEMBER_POSSESSION_REQUIRED');
  expect(existsSync(join(h.security, 'transaction.json'))).toBe(false);
});
