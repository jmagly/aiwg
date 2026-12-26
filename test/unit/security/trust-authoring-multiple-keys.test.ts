// Multi-key drafts use registered public metadata and the unchanged root/grant validators.
import { createPublicKey } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authoringFixture, treeBytes, type AuthoringFixture } from '../../fixtures/effects/authorization-trust-authoring.js';
import { testKey } from '../effects/helpers.js';
import { bootstrapTrustRoot, canonicalJson, publicKeyFingerprint, sha256, validateTrustRoot } from '../../../src/security/artifact-trust.js';
import { parseDraft, validateAuthoringBody } from '../../../src/security/trust-authoring.js';
import { roleBindingDigest } from '../../../src/roles/bundle.js';
import { compileAccessRole } from '../../../src/roles/compile.js';
import { delegationKeys } from '../../../src/security/trust-delegation-keys.js';
import { approvalDelegationFailure, grantDelegationFailure } from '../../../src/effects/authorization-trust.js';
import { grantFixture } from '../../fixtures/effects/build-grant-fixtures.js';
import type { AuthorizationGrantV2 } from '../../../src/effects/authorization-grant.js';
import { runtime } from '../../../src/effects/host-registry/runtime.mjs';

let h: AuthoringFixture;
const issuedAt = '2026-12-25T00:00:00Z';
beforeEach(() => {
  h = authoringFixture();
  h.registry.providers.push({ ...h.registry.providers[0], id: 'spare', path: h.file('never-read-spare'),
    publicSpkiDer: createPublicKey(testKey('spare')).export({ format: 'der', type: 'spki' }).toString('base64') });
  h.save();
});
afterEach(() => h.cleanup());
function initArgs(out = 'draft.json', admin = false): string[] {
  const args = h.initArgs(out);
  args.splice(args.indexOf('--principal'), 2);
  if (admin) {
    for (const flag of ['--role-file', '--agent', '--repo', '--environment']) args.splice(args.indexOf(flag), 2);
    args.push('--admin-delegation-ref', 'maintenance', '--admin-resource', 'host:effect-key-registry');
  }
  return [...args, '--issued-at', issuedAt];
}
function keyArgs(admin = false): string[] {
  const flag = admin ? '--admin-delegation-key' : '--delegation-key';
  return [flag, 'operator=routine', flag, 'backup=spare'];
}
async function refuses(args: string[], code: string, exit = 2) {
  const before = treeBytes(h.home);
  const { response, result } = await h.run(args);
  expect(response.exitCode, response.message).toBe(exit);
  expect(result.reason).toBe(code);
  expect(result.authoring).toBeNull();
  expect(treeBytes(h.home)).toEqual(before);
}

describe('several registered identities in one draft delegation', () => {
  it.each([false, true].flatMap(admin => [false, true].map(inline => ({ admin, inline }))))('preserves reversed key order (administrative=$admin, inline=$inline)', async ({ admin, inline }) => {
    const flag = admin ? '--admin-delegation-key' : '--delegation-key';
    const keys = ['backup=spare', 'operator=routine'].flatMap(value => inline ? [`${flag}=${value}`] : [flag, value]);
    const { response } = await h.run([...initArgs('reversed.json', admin), ...keys]);
    expect(response.exitCode, response.message).toBe(0);
    const draft = parseDraft(readFileSync(h.file('reversed.json')));
    expect(draft.signed.delegations[0].keyIds).toEqual(['backup', 'operator']);
    expect(draft.hostKeyId).toBe(admin ? null : `sha256:${publicKeyFingerprint(h.registry.providers[1].publicSpkiDer)}`);
  });
  it.each([false, true])('uses one double-sampled registry snapshot per list (administrative=%s)', async admin => {
    const fs = runtime.fs;
    const openSync = vi.fn(fs.openSync);
    runtime.fs = { ...fs, openSync };
    try {
      const { response } = await h.run([...initArgs('snapshot.json', admin), ...keyArgs(admin)]);
      expect(response.exitCode, response.message).toBe(0);
      expect(openSync.mock.calls.filter(([path]) => path === h.registryFile)).toHaveLength(2);
    } finally { runtime.fs = fs; }
  });
  it.each([false, true])('authors, signs and validates multi-key roots (administrative=%s)', async admin => {
    const { response } = await h.run([...initArgs('draft.json', admin), ...keyArgs(admin)]);
    expect(response.exitCode, response.message).toBe(0);
    const draft = parseDraft(readFileSync(h.file('draft.json')));
    expect((await h.attach()).response.exitCode).toBe(0);
    const bytes = readFileSync(h.file('root.json'));
    const root = bootstrapTrustRoot(bytes, sha256(bytes)).root;
    const delegation = root.signed.delegations[0];
    expect(delegation.keyIds).toEqual(['operator', 'backup']);
    expect(delegation.threshold).toBe(1);
    expect(() => validateTrustRoot(root)).not.toThrow();
    expect(bootstrapTrustRoot(bytes, sha256(bytes)).authorizedIdentities).toEqual(['offline']);
    for (const principal of delegation.keyIds) {
      const identity = root.signed.identities.find(identity => identity.id === principal)!;
      expect(identity.kind).toBe('public-key');
      if (identity.kind !== 'public-key') throw new Error('Expected public key');
      const keyId = `sha256:${publicKeyFingerprint(identity.publicKey)}`;
      const request = { keyId, signer: { principal, keyId }, delegationRef: delegation.id,
        tier: admin ? 'administrative' as const : 'standard' as const, createdAt: issuedAt, scope: delegation.authorizationScope! };
      expect(approvalDelegationFailure(root, request, keyId, issuedAt, issuedAt)).toBeNull();
      if (!admin) {
        const grant: AuthorizationGrantV2 = { ...grantFixture(), apiVersion: 'authorization-grant.aiwg.io/v2',
          ...request, actionDigest: roleBindingDigest(compileAccessRole(readFileSync(h.file('role.yaml'), 'utf8')),
            { agent: 'researcher', repo: 'example/repo', environment: 'local' }, h.workspace),
          scope: { categories: ['role.change', 'role.assign'], resources: [`role:${draft.roleInputs[0].roleSha256}`],
            targets: [`workspace:${h.workspace}`, 'repo:example/repo', 'agent:researcher'], environments: ['local'], verbs: ['compile', 'assign'] } };
        expect(grantDelegationFailure(root, grant, keyId, issuedAt, issuedAt)).toBeNull();
        grant.signer.principal = 'offline';
        expect(grantDelegationFailure(root, grant, keyId, issuedAt, issuedAt)).toContain('signer-key-mismatch');
      }
    }
    const first = root.signed.identities.find(identity => identity.id === 'operator')!;
    if (first.kind !== 'public-key') throw new Error('Expected public key');
    expect(draft.hostKeyId).toBe(admin ? null : `sha256:${publicKeyFingerprint(first.publicKey)}`);
  });

  it.each([false, true])('keeps single-key draft bytes identical to the pre-change CLI (administrative=%s)', async admin => {
    // The fixture was captured from the pre-change initTrustDraft; only its absolute role path is substituted.
    const golden = readFileSync('test/fixtures/effects/trust-draft-single-key.json', 'utf8')
      .replace('"__ROLE_FILE__"', JSON.stringify(h.file('role.yaml')));
    const legacy = await h.run([...h.initArgs('legacy.json'), '--issued-at', issuedAt]);
    expect(legacy.response.exitCode, legacy.response.message).toBe(0);
    expect(readFileSync(h.file('legacy.json'))).toEqual(Buffer.from(golden));
    if (admin) {
      const legacyAdmin = initArgs('admin-legacy.json', true);
      expect((await h.run([...legacyAdmin, '--admin-principal', 'operator', '--admin-approval-ref', 'routine'])).response.exitCode).toBe(0);
      expect((await h.run([...initArgs('admin-new.json', true), '--admin-delegation-key', 'operator=routine'])).response.exitCode).toBe(0);
      expect(readFileSync(h.file('admin-new.json'))).toEqual(readFileSync(h.file('admin-legacy.json')));
    } else {
      expect((await h.run([...initArgs('new.json'), '--delegation-key', 'operator=routine'])).response.exitCode).toBe(0);
      expect(readFileSync(h.file('new.json'))).toEqual(Buffer.from(golden));
    }
  });

  it.each([false, true].flatMap(admin => ['add', 'replace'].map(change => ({ admin, change }))))('uses multi-key flags in next $change drafts (administrative=$admin)', async ({ admin, change }) => {
    await h.init(admin ? ['--admin-delegation-ref', 'maintenance', '--admin-resource', 'host:effect-key-registry'] : []);
    expect((await h.attach()).response.exitCode).toBe(0);
    const bytes = readFileSync(h.file('root.json'));
    writeFileSync(h.file('state.json'), canonicalJson(bootstrapTrustRoot(bytes, sha256(bytes)).state));
    const base = ['--current', h.file('root.json'), '--state', h.file('state.json')];
    const initial = parseDraft(readFileSync(h.file('draft.json')));
    const roleFlags = ['--role-file', h.file('role.yaml'), '--agent', 'researcher', '--repo', 'example/repo', '--environment', 'local'];
    const editFlags = admin ? ['--admin-delegation-ref', change === 'add' ? 'second-maintenance' : 'maintenance',
      '--admin-resource', 'host:effect-key-registry'] : ['--delegation-ref', change === 'add' ? 'second' : 'research', ...roleFlags];
    const { response } = await h.run(['trust', 'draft', 'next', ...base, '--out', h.file('next.json'), '--expires-at', '2099-01-01T00:00:00Z',
      '--change', `${change}-${admin ? 'admin-' : ''}delegation`, ...editFlags, ...keyArgs(admin)]);
    expect(response.exitCode, response.message).toBe(0);
    const next = parseDraft(readFileSync(h.file('next.json')));
    expect(next.signed.delegations.at(-1)!.keyIds).toEqual(['operator', 'backup']);
    expect(next.signed.version).toBe(2);
    expect(next.signed.root).toEqual(initial.signed.root);
    expect(next.signatures).toEqual([]);
    expect(() => validateAuthoringBody(next.signed)).not.toThrow();
    expect((await h.attach(h.file('next.json'), h.file('next-root.json'), h.key, 'offline', base)).response.exitCode).toBe(0);
    expect(() => validateTrustRoot(JSON.parse(readFileSync(h.file('next-root.json'), 'utf8')))).not.toThrow();
  });
});

describe('specific multi-key refusals without publication', () => {
  it.each([false, true])('refuses duplicate IDs even with different providers (administrative=%s)', async admin => {
    const flag = admin ? '--admin-delegation-key' : '--delegation-key';
    for (const provider of ['routine', 'spare']) await refuses([...initArgs('no.json', admin), flag, 'operator=routine', flag, `operator=${provider}`], 'DELEGATION_KEY_DUPLICATE');
  });
  it.each([false, true].flatMap(admin => ['', ' ', 'missing', 'next-flag'].map(value => ({ admin, value }))))('refuses empty key sets: $value (administrative=$admin)', async ({ admin, value }) => {
    const flag = admin ? '--admin-delegation-key' : '--delegation-key';
    const flags = value === 'missing' ? [flag] : value === 'next-flag' ? [flag, '--dry-run'] : [`${flag}=${value}`];
    await refuses([...initArgs('no.json', admin), ...flags], 'DELEGATION_KEYS_EMPTY');
  });
  it.each([false, true].flatMap(admin => ['root=routine', 'bad/id=spare', 'bad\nid=spare', 'backup=missing', 'unknown', '=spare', 'backup=', 'backup=spare=extra'].map(value => ({ admin, value }))))('refuses invalid identity $value (administrative=$admin)', async ({ admin, value }) => {
    const flag = admin ? '--admin-delegation-key' : '--delegation-key';
    await refuses([...initArgs('no.json', admin), flag, value], 'DELEGATION_KEY_IDENTITY_INVALID');
  });
  it('refuses an empty internal list with the same code', () => {
    expect(() => delegationKeys(new Map([['--delegation-key', []]]), false)).toThrowError('DELEGATION_KEYS_EMPTY');
  });
  it.each([false, true])('refuses mixed singular and set selectors (administrative=%s)', async admin => {
    const prefix = admin ? '--admin-' : '--';
    for (const name of ['principal', 'approval-ref', 'host-key-id', 'host-keyring-file']) {
      await refuses([...initArgs('no.json', admin), ...keyArgs(admin), `${prefix}${name}`, 'operator'], 'DELEGATION_KEY_OPTIONS_CONFLICT');
    }
  });
  it.each(['init', 'add-admin-delegation', 'replace-admin-delegation'])('refuses a bare principal with admin keys in %s', async change => {
    let args = initArgs('no.json', true);
    if (change !== 'init') {
      await h.init(['--admin-delegation-ref', 'maintenance', '--admin-resource', 'host:effect-key-registry']);
      expect((await h.attach()).response.exitCode).toBe(0);
      const bytes = readFileSync(h.file('root.json'));
      writeFileSync(h.file('state.json'), canonicalJson(bootstrapTrustRoot(bytes, sha256(bytes)).state));
      args = ['trust', 'draft', 'next', '--current', h.file('root.json'), '--state', h.file('state.json'),
        '--change', change, '--out', h.file('no.json'), '--expires-at', '2099-01-01T00:00:00Z',
        '--admin-delegation-ref', change.startsWith('add') ? 'second-maintenance' : 'maintenance',
        '--admin-resource', 'host:effect-key-registry'];
    }
    await refuses([...args, ...keyArgs(true), '--principal', 'ignored'], 'DELEGATION_KEY_OPTIONS_CONFLICT');
  });
  it.each([false, true])('preserves draft identity rebinding errors (administrative=%s)', async admin => {
    const args = [...initArgs('no.json', admin), admin ? '--admin-delegation-key' : '--delegation-key', 'offline=routine'];
    const before = treeBytes(h.home);
    const response = await h.text(args);
    expect(response.exitCode).toBe(2);
    expect(response.message).toContain('Identity rebinding requires a new ID');
    expect(response.message).not.toContain('DELEGATION_KEY_IDENTITY_INVALID');
    expect(treeBytes(h.home)).toEqual(before);
  });
  it.each([false, true])('preserves git-dir safety errors (administrative=%s)', async admin => {
    writeFileSync(`${h.workspace}/.git`, 'unsafe git routing');
    const before = treeBytes(h.home);
    const response = await h.text([...initArgs('no.json', admin), ...keyArgs(admin)]);
    expect(response.exitCode).toBe(2);
    expect(response.message).toContain('HOST_GITDIR_UNSAFE');
    expect(response.message).not.toContain('DELEGATION_KEY_IDENTITY_INVALID');
    expect(treeBytes(h.home)).toEqual(before);
  });
  it.each([false, true])('classifies an inline option-looking identity as invalid (administrative=%s)', async admin => {
    await refuses([...initArgs('no.json', admin), `${admin ? '--admin-delegation-key' : '--delegation-key'}=--bad=provider`],
      'DELEGATION_KEY_IDENTITY_INVALID');
  });
  it.each([false, true])('refuses a key list without its delegation flags (administrative=%s)', async admin => {
    const args = initArgs('no.json', admin);
    args.splice(args.indexOf(admin ? '--admin-delegation-ref' : '--role-file'), 2);
    await refuses([...args, ...keyArgs(admin)], 'DELEGATION_KEY_OPTIONS_CONFLICT');
  });
  it('keeps the role principal separate from an administrative key list', async () => {
    const { response } = await h.run([...h.initArgs(), '--admin-delegation-ref', 'maintenance',
      '--admin-resource', 'host:effect-key-registry', ...keyArgs(true)]);
    expect(response.exitCode, response.message).toBe(0);
    expect(parseDraft(readFileSync(h.file('draft.json'))).signed.delegations.map(entry => entry.keyIds))
      .toEqual([['operator'], ['operator', 'backup']]);
  });
  it('keeps a role key list separate from administrative singular selectors and assertions', async () => {
    writeFileSync(h.file('admin-ring.json'), JSON.stringify({ keys: [{
      keyid: `sha256:${publicKeyFingerprint(h.registry.providers[0].publicSpkiDer)}`,
      publicKey: h.registry.providers[0].publicSpkiDer,
    }] }));
    const { response } = await h.run([...initArgs(), ...keyArgs(), '--admin-delegation-ref', 'maintenance',
      '--admin-resource', 'host:effect-key-registry', '--admin-principal', 'operator', '--admin-approval-ref', 'routine',
      '--admin-host-key-id', `sha256:${publicKeyFingerprint(h.registry.providers[0].publicSpkiDer)}`,
      '--admin-host-keyring-file', h.file('admin-ring.json')]);
    expect(response.exitCode, response.message).toBe(0);
    expect(parseDraft(readFileSync(h.file('draft.json'))).signed.delegations.map(entry => entry.keyIds))
      .toEqual([['operator', 'backup'], ['operator']]);
  });
  it('allows the same identity IDs in role and admin lists when bound to the same keys', async () => {
    const { response } = await h.run([...initArgs(), ...keyArgs(), '--admin-delegation-ref', 'maintenance',
      '--admin-resource', 'host:effect-key-registry', ...keyArgs(true)]);
    expect(response.exitCode, response.message).toBe(0);
    const draft = parseDraft(readFileSync(h.file('draft.json')));
    expect(draft.signed.delegations.map(entry => entry.keyIds)).toEqual([['operator', 'backup'], ['operator', 'backup']]);
    expect(draft.signed.identities.map(identity => identity.id)).toEqual(['offline', 'operator', 'backup']);
  });
  it('preserves enrolled identity rebinding refusals', async () => {
    h.registry.projects[0].approvals.push({ principal: 'operator', tier: 'standard', providerRef: 'routine', mode: 'legacy-bound',
      publicSpkiDer: h.registry.providers[0].publicSpkiDer, delegationIds: ['research'] }); h.save();
    await refuses([...initArgs('no.json'), '--delegation-key', 'operator=spare'], 'HOST_APPROVAL_REBIND_REQUIRED', 6);
  });
});
