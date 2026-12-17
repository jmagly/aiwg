// Accepted legacy authority remains readable; never-adopted invalid roots receive bounded archive guidance.
import { writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { authoringFixture, type AuthoringFixture } from '../../fixtures/effects/authorization-trust-authoring.js';
import { legacyTrust } from '../../fixtures/effects/authorization-trust-legacy.js';
import { bootstrapTrustRoot, canonicalJson, sha256 } from '../../../src/security/artifact-trust.js';
import { parsePublicTrustRoot } from '../../../src/security/trust-authoring.js';
import { readHostGrantContext } from '../../../src/effects/host-registry/grant-policy.js';
import { adoptionArgv } from '../../../src/effects/host-registry/inventory.js';
import { authoringReport, hostResult, renderTrustResult } from '../../../src/security/trust-authoring-report.js';
import { registryStatus } from '../../../src/effects/host-registry/status.js';
import { selectedProvider } from '../../../src/effects/host-registry/selection.js';
import { EffectLedgerError } from '../../../src/effects/errors.js';
import { validLegacyRoot } from '../../../src/effects/host-registry/legacy-root.js';
import { sign } from 'node:crypto';
import { trustRootSigningBytes, verifyThresholdSignatures } from '../../../src/security/artifact-trust.js';
import { effectSession } from '../../../src/effects/host.js';

let h: AuthoringFixture;
beforeEach(() => { h = authoringFixture(); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg')); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); h.cleanup(); });
function seed(expired = false, nonStrict = true) {
  const f = legacyTrust('ed25519');
  if (nonStrict) f.root.signed.delegations[0].authorizationScope!.resources = ['role:*'];
  if (expired) { f.root.signed.expiresAt = '2026-12-01T00:00:00Z'; f.root.signed.delegations[0].expiresAt = f.root.signed.expiresAt; }
  const bytes = f.signBody(f.root), state = Buffer.from(canonicalJson(bootstrapTrustRoot(bytes, sha256(bytes), f.root.signed.issuedAt).state));
  writeFileSync(join(h.workspace, '.aiwg/security/artifact-trust-root.json'), bytes, { mode: 0o600 });
  writeFileSync(join(h.workspace, '.aiwg/security/artifact-trust-state.json'), state, { mode: 0o600 });
  h.registry.projects[0].acceptedRoot = { rootSha256: sha256(bytes), version: 1 };
  h.registry.projects[0].acceptedStateDigest = `sha256:${sha256(state)}`; h.save();
  return { ...f, bytes };
}
it('an adopted, signed non-strict legacy root keeps passing grant checks', () => {
  const f = seed(); expect(() => parsePublicTrustRoot(f.bytes)).toThrow('Invalid exact-role delegation');
  expect(readHostGrantContext(h.workspace, new Date().toISOString()).root.signed).toEqual(f.root.signed);
});
it('expired signed legacy authority gets repin guidance and never archive-invalid', async () => {
  seed(true);
  expect(() => readHostGrantContext(h.workspace, new Date().toISOString())).toThrow(/HOST_ROOT_EXPIRED.*repin/);
  const { argv } = await adoptionArgv(await effectSession(h.workspace, 'custom'));
  expect(argv).toContain('repin'); expect(argv).not.toContain('archive-invalid');
});
it('other policy refusals identify the policy and never generate archive-invalid', async () => {
  seed();
  const guidance = await adoptionArgv(await effectSession(h.workspace, 'custom'));
  expect(guidance).toMatchObject({ kind: 'policy-refused', argv: [] });
  expect(guidance.kind === 'policy-refused' && guidance.detail).toContain('externally signed N+1 root');
  expect(guidance.kind === 'policy-refused' && guidance.detail).toContain('The adoption preview names changed or new roles; those roles stay unapproved on this host and cannot be used for approvals until strict approval enrollment is available.');
});
it.each(['malformed', 'bad-signature'] as const)('%s roots still get the exact archive-invalid command', async kind => {
  const f = seed(false, false);
  const file = join(h.workspace, '.aiwg/security/artifact-trust-root.json');
  if (kind === 'bad-signature') f.root.signatures[0].sig = Buffer.alloc(64).toString('base64');
  writeFileSync(file, kind === 'malformed' ? '{bad' : canonicalJson(f.root));
  const { argv } = await adoptionArgv(await effectSession(h.workspace, 'custom'));
  expect(argv.slice(0, 4)).toEqual(['aiwg', 'effect', 'keys', 'adopt']);
  expect(argv[argv.indexOf('--trust') + 1]).toBe('archive-invalid');
  expect(argv[argv.indexOf('--trust-root') + 1]).toBe(file);
});
it.each([
  { resource: 'role:sha256:' + 'a'.repeat(64) + '\u202e', escaped: '"role:sha256:' + 'a'.repeat(64) + '\\u202e"' },
  { resource: 'role:sha256:' + 'a'.repeat(64) + ', any role', escaped: '"role:sha256:' + 'a'.repeat(64) + ', any role"' },
])(
  'default inspection quotes an entire nonliteral role resource: $resource', async ({ resource, escaped }) => {
    const f = legacyTrust('ed25519'); f.root.signed.delegations = [];
    f.root.signed.root.authorizationScope!.resources = [resource];
    writeFileSync(h.file('root.json'), f.signBody(f.root));
    const result = hostResult('inspect-file', 'PUBLIC_TRUST_INSPECTED');
    result.authoring = authoringReport(f.root, 'inspect-file', 'root', false);
    const message = renderTrustResult(result);
    expect(message).toContain(`Resources: ${escaped}.`); expect(message).not.toContain('\u202e');
  });

it('policy-refused never-adopted roots preserve status and signing-gate refusal codes', async () => {
  seed(); unlinkSync(h.registryFile);
  writeFileSync(join(h.workspace, '.aiwg/aiwg.config'), JSON.stringify({ effects: { tenant: 'local', project: 'fixture', keyProvider: { type: 'file', path: h.file('unread-private') } } }));
  const status = await registryStatus(h.workspace);
  expect(status).toMatchObject({ reason: 'HOST_ADOPTION_REQUIRED', registryState: 'needs-adopt', exitCode: 2, adoptArgv: [], remediationArgv: [] });
  expect(status.reasonDetail).toContain('externally signed N+1 root'); expect(status.reasonDetail).toContain('--next-root');
  const error = await selectedProvider(await effectSession(h.workspace, 'custom')).catch(error => error);
  expect(error).toBeInstanceOf(EffectLedgerError); expect(error.reason).toBe('host-adoption-required'); expect(error.exitCode).toBe(2);
  expect(error.message).toContain('externally signed N+1 root'); expect(error.message).not.toContain('repin');
});
it('near-duplicate labels with insufficient normalized quorum are archive-eligible', async () => {
  const f = seed(false, false), root = f.root;
  root.signed.root.keyIds = ['root', 'operator@example.test']; root.signed.root.threshold = 2;
  root.signed.identities[0].independenceGroup = 'Joe'; root.signed.identities[1].independenceGroup = ' joe ';
  f.signBody(root);
  const { testKey } = await import('../effects/helpers.js');
  root.signatures.push({ identityId: 'operator@example.test', sig: sign(null, trustRootSigningBytes(root), testKey('a')).toString('base64') });
  const bytes = Buffer.from(canonicalJson(root));
  expect(verifyThresholdSignatures(trustRootSigningBytes(root), root.signatures, root.signed.root.keyIds, 2, root.signed.identities).satisfied).toBe(true);
  expect(validLegacyRoot(bytes)).toBe(false);
  writeFileSync(join(h.workspace, '.aiwg/security/artifact-trust-root.json'), bytes);
  unlinkSync(h.registryFile);
  const guidance = await adoptionArgv(await effectSession(h.workspace, 'custom'));
  expect(guidance.kind).toBe('adopt'); expect(guidance.argv).toContain('archive-invalid');
});
