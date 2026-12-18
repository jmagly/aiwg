// Expiry advice follows the root being checked across inspection, update, repin and first adoption.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authoringFixture, treeBytes, type AuthoringFixture } from '../../fixtures/effects/authorization-trust-authoring.js';
import { legacyTrust } from '../../fixtures/effects/authorization-trust-legacy.js';
import { repinFixture } from '../../fixtures/effects/authorization-trust-repin.js';
import { bootstrapTrustRoot, canonicalJson, sha256 } from '../../../src/security/artifact-trust.js';
import { installAcceptedTrust, prepareTrustInstall } from '../../../src/security/trust-paired-installer.js';
import { recheckLoadedOperation } from '../../../src/effects/host-registry/proposal-recheck.js';
import { adoptionNext } from '../../../src/effects/host-registry/adoption-next.js';
import { readJevRegistry } from '../../../src/effects/host-registry/store.mjs';

let h: AuthoringFixture;
const start = '2026-12-17T00:00:00Z', boundary = '2026-12-17T00:01:00Z', later = '2026-12-17T00:02:00Z';
const resign = 'create a new draft with a later expiry and have it signed again';
const repin = 'aiwg verify trust repin --help';
beforeEach(() => { h = authoringFixture(); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg')); vi.useFakeTimers(); vi.setSystemTime(new Date(start)); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); h.cleanup(); });

function pair(expired: 'accepted' | 'candidate') {
  const f = legacyTrust('ed25519');
  f.root.signed.expiresAt = expired === 'accepted' ? boundary : later;
  f.root.signed.delegations.forEach(role => { role.expiresAt = f.root.signed.expiresAt; });
  const previous = f.signBody(f.root), state = Buffer.from(canonicalJson(bootstrapTrustRoot(previous, sha256(previous), start).state));
  writeFileSync(join(h.workspace, '.aiwg/security/artifact-trust-root.json'), previous);
  writeFileSync(join(h.workspace, '.aiwg/security/artifact-trust-state.json'), state);
  for (const [bytes, kind] of [[previous, 'roots'], [state, 'states']] as const) {
    mkdirSync(join(h.security, kind), { recursive: true, mode: 0o700 });
    writeFileSync(join(h.security, kind, `${sha256(bytes)}.json`), bytes, { mode: 0o600 });
  }
  h.registry.projects[0].acceptedRoot = { rootSha256: sha256(previous), version: 1 };
  h.registry.projects[0].acceptedStateDigest = `sha256:${sha256(state)}`; h.save();
  f.root.signed.version++; f.root.signed.issuedAt = start;
  f.root.signed.expiresAt = expired === 'candidate' ? boundary : later;
  f.root.signed.delegations.forEach(role => { role.expiresAt = f.root.signed.expiresAt; });
  const next = f.signBody(f.root); writeFileSync(h.file('next.json'), next);
  return { previous, state, next };
}
function advice(message: string, expired: 'accepted' | 'candidate') {
  expect(message).toContain('HOST_ROOT_EXPIRED');
  expect(message).toContain(expired === 'accepted' ? repin : resign);
  expect(message).not.toContain(expired === 'accepted' ? resign : repin);
  expect(message).not.toContain('draft init');
}

it.each(['accepted', 'candidate', 'initial'] as const)('expired inspection identifies the %s root by its exact fingerprint', async which => {
  const f = pair(which === 'accepted' ? 'accepted' : 'candidate');
  const path = h.file('inspection.json'); writeFileSync(path, which === 'accepted' ? f.previous : f.next);
  if (which === 'initial') { h.registry.projects[0].acceptedRoot = null; delete h.registry.projects[0].acceptedStateDigest; h.save(); }
  vi.setSystemTime(new Date(boundary));
  const before = treeBytes(h.home);
  const result = await h.run(['trust', 'inspect', '--file', path]);
  expect(result.response.exitCode).toBe(1);
  expect(result.result.reasonDetail).toContain(which === 'accepted' ? 'prepare the next version externally' : resign);
  expect(result.result.remediationArgv).toEqual(which === 'accepted' ? ['aiwg', 'verify', 'trust', 'repin', '--help']
    : which === 'initial' ? ['aiwg', 'verify', 'trust', 'draft', 'init', '--help'] : []);
  const text = await h.text(['trust', 'inspect', '--file', path]);
  expect(text.message).not.toContain('Next: aiwg verify trust bootstrap');
  if (which === 'accepted') expect(text.message).toContain('Next: '+['aiwg', 'verify', 'trust', 'repin', '--help'].map(arg => JSON.stringify(arg)).join(' '));
  if (which === 'candidate') {
    expect(text.message).not.toContain('draft init');
    expect(text.message).toContain('Next: Prepare a new candidate with a later expiry and have it signed again.');
    expect(text.message).not.toContain('missing root members');
  }
  expect(treeBytes(h.home)).toEqual(before);
});

it.each((['direct', 'saved'] as const).flatMap(route => (['accepted', 'candidate'] as const).map(expired => ({ route, expired }))))(
  'the $route update recheck identifies an expired $expired root in the proposal window', async ({ route, expired }) => {
    vi.setSystemTime(new Date(start));
    const f = pair(expired);
    const prepared = await prepareTrustInstall({ operation: 'update', workspace: h.workspace,
      args: ['--next', h.file('next.json'), '--fingerprint', sha256(f.next), '--expected-installed-root-sha256', sha256(f.previous),
        '--expected-registry-digest', (await readJevRegistry())!.digest, '--interactive'] });
    const before = treeBytes(h.home);
    vi.setSystemTime(new Date(boundary));
    const check = route === 'direct' ? prepared.recheck! : () => recheckLoadedOperation(prepared);
    const error = await check().then(() => null, error => error);
    expect(error).toBeInstanceOf(Error); advice(error.message, expired);
    expect(treeBytes(h.home)).toEqual(before);
});

it('an expired repin candidate asks for re-signing while the expired accepted predecessor is verified historically', async () => {
  const f = repinFixture(h);
  const valid = await installAcceptedTrust({ operation: 'repin', workspace: h.workspace, args: [...f.args, '--dry-run'] });
  expect(valid.exitCode, JSON.stringify(valid)).toBe(0);
  f.root.signed.expiresAt = boundary;
  f.root.signed.delegations.forEach(role => { role.expiresAt = boundary; });
  const bytes = f.signBody(f.root); writeFileSync(h.file('next.json'), bytes);
  const args = [...f.args]; args[args.indexOf('--fingerprint') + 1] = sha256(bytes);
  vi.setSystemTime(new Date(boundary));
  const before = treeBytes(h.home);
  const refused = await installAcceptedTrust({ operation: 'repin', workspace: h.workspace, args });
  advice(refused.reason + ': ' + refused.reasonDetail, 'candidate');
  expect(treeBytes(h.home)).toEqual(before);
});

it('an expired next-root adoption candidate asks for re-signing even without an accepted root', () => {
  const f = pair('candidate');
  h.registry.projects[0].acceptedRoot = null; delete h.registry.projects[0].acceptedStateDigest; h.save();
  vi.setSystemTime(new Date(boundary));
  const before = treeBytes(h.home);
  expect(() => adoptionNext(f.previous, f.state, f.next)).toThrow('HOST_ROOT_EXPIRED');
  try { adoptionNext(f.previous, f.state, f.next); } catch (error) { advice((error as Error).message, 'candidate'); }
  expect(treeBytes(h.home)).toEqual(before);
});

it('adoption accepts a live next-root candidate while the project has no accepted root', () => {
  const f = pair('accepted');
  h.registry.projects[0].acceptedRoot = null; delete h.registry.projects[0].acceptedStateDigest; h.save();
  const result = adoptionNext(f.previous, f.state, f.next);
  expect(result.root.signed.version).toBe(2);
  expect(readFileSync(h.registryFile, 'utf8')).toContain('"acceptedRoot":null');
});

it('adoption refuses an expired unaccepted predecessor before considering the next-root candidate', () => {
  const f = pair('accepted');
  h.registry.projects[0].acceptedRoot = null; delete h.registry.projects[0].acceptedStateDigest; h.save();
  vi.setSystemTime(new Date(boundary));
  const before = treeBytes(h.home);
  expect(() => adoptionNext(f.previous, f.state, f.next)).toThrow('ADOPT_NEXT_PREDECESSOR_INVALID');
  expect(treeBytes(h.home)).toEqual(before);
});
