// Public ceremony regressions cover stale inputs, encoding, transition time and inspection semantics.
import { createPublicKey, sign } from 'node:crypto';
import { chmodSync, linkSync, mkdirSync, readFileSync, writeFileSync, openSync, closeSync, ftruncateSync, readdirSync, symlinkSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authoringFixture, treeBytes, type AuthoringFixture } from '../../fixtures/effects/authorization-trust-authoring.js';
import { legacyTrust, p256Key, p256Sign, p256Scalars, p256Der, p256Order } from '../../fixtures/effects/authorization-trust-legacy.js';
import { testKey } from '../effects/helpers.js';
import { asRoot, parseDraft, publicIdentity, signatureProgress } from '../../../src/security/trust-authoring.js';
import { bootstrapTrustRoot, canonicalJson, channelStateKey, sha256, trustRootSigningBytes } from '../../../src/security/artifact-trust.js';
import { runtime } from '../../../src/effects/host-registry/runtime.mjs';

let h: AuthoringFixture;
beforeEach(() => { h = authoringFixture(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); h.cleanup(); });
async function refused(argv: string[], reason = 'INVALID_AUTHORING_INPUT', exit = 2) {
  const before = treeBytes(h.home), { response, result } = await h.run(argv);
  expect(response.exitCode, response.message).toBe(exit); expect(result.reason).toBe(reason);
  expect(result.localAuthority).toBe(false); expect(result.independentCheck).toBe(false);
  expect(treeBytes(h.home)).toEqual(before);
}
const attachArgs = (digest: string, signer = 'offline', encoding = 'ed25519-raw') => ['trust', 'attach-signature', '--draft', h.file('draft.json'),
  '--identity-id', signer, '--signature-file', h.file('signature'), '--signature-encoding', encoding, '--payload-sha256', digest, '--out', h.file('no.json')];

describe('P01/P02 public exact-body ceremony', () => {
  it.each(['ed25519', 'p256'] as const)('%s exports, inspects and externally signs exact bytes without provider/network/shell use', async algorithm => {
    h.cleanup(); h = authoringFixture(algorithm === 'p256' ? p256Key() : testKey('trust-root'));
    const exec = vi.spyOn(runtime, 'exec').mockImplementation(() => { throw new Error('PRIVATE_HELPER_CALLED'); });
    const fetch = vi.fn(() => { throw new Error('NETWORK_CALLED'); }); vi.stubGlobal('fetch', fetch);
    const sourceRead = vi.spyOn(runtime.fs, 'readFileSync');
    const draft = await h.init();
    const exported = await h.run(['trust', 'export-signing-bytes', '--draft', h.file('draft.json'), '--out', h.file('payload')]);
    expect(exported.response.exitCode, exported.response.message).toBe(0);
    const payload = readFileSync(h.file('payload')); expect(payload).toEqual(trustRootSigningBytes(asRoot(draft)));
    const inspected = await h.run(['trust', 'inspect', '--signing-bytes', h.file('payload')]);
    expect(inspected.response.exitCode, inspected.response.message).toBe(0);
    expect(inspected.result.authoring).toMatchObject({ signaturesAvailable: false, finalFingerprint: null, progress: null, createdOutput: null });
    const attached = await h.attach(); expect(attached.response.exitCode, attached.response.message).toBe(0);
    const bytes = readFileSync(h.file('root.json'));
    expect(bootstrapTrustRoot(bytes, sha256(bytes)).authorizedIdentities).toEqual(['offline']);
    const file = await h.run(['trust', 'inspect', '--file', h.file('root.json')]);
    expect(file.response.exitCode, file.response.message).toBe(0);
    expect(file.result.authoring!.finalFingerprint).toBe(`sha256:${sha256(bytes)}`);
    writeFileSync(h.file('state.json'), canonicalJson(bootstrapTrustRoot(bytes, sha256(bytes)).state));
    const base = ['--current', h.file('root.json'), '--state', h.file('state.json')];
    const next = await h.run(['trust', 'draft', 'next', ...base, '--change', 'remove-delegation', '--delegation-ref', 'research', '--expires-at', '2099-01-01T00:00:00Z', '--out', h.file('next.json')]);
    expect(next.response.exitCode, next.response.message).toBe(0);
    expect((await h.run(['trust', 'export-signing-bytes', ...base, '--draft', h.file('next.json'), '--out', h.file('next-payload')])).response.exitCode).toBe(0);
    expect((await h.attach(h.file('next.json'), h.file('next-root.json'), h.key, 'offline', base)).response.exitCode).toBe(0);
    expect(exec).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
    expect(sourceRead.mock.calls.some(([path]) => String(path).includes('never-read-private-key'))).toBe(false);
    expect(attached.result.remediationArgv).toContain('inspect');
    expect(attached.result.remediationArgv).not.toContain('--fingerprint');
    expect(attached.result.remediationArgv).not.toContain(sha256(bytes));
  });

  it('P02 accepts high and low S on exact P-256 body, refuses hashing twice and newline', async () => {
    h.cleanup(); h = authoringFixture(p256Key()); const draft = await h.init(), payload = trustRootSigningBytes(asRoot(draft));
    const sig = p256Sign(payload, h.key), [r, s] = p256Scalars(sig);
    for (const [index, signature] of [sig, p256Der(r, p256Order - s)].entries()) {
      writeFileSync(h.file('signature'), signature);
      const args = attachArgs(sha256(payload), 'offline', 'p256-der'); args[args.length - 1] = h.file(`root-${index}.json`);
      const result = await h.run(args); expect(result.response.exitCode, result.response.message).toBe(0);
    }
    for (const wrong of [Buffer.from(sha256(payload), 'hex'), Buffer.concat([payload, Buffer.from('\n')])]) {
      writeFileSync(h.file('signature'), p256Sign(wrong, h.key)); await refused(attachArgs(sha256(payload), 'offline', 'p256-der'));
    }
  });

  it.each(['unknown-signer', 'invalid-retained', 'stale-hash', 'wrong-length', 'wrong-encoding', 'body-edit'] as const)('P02 refuses %s and preserves all protected bytes', async change => {
    const draft = await h.init(), payload = trustRootSigningBytes(asRoot(draft));
    writeFileSync(h.file('signature'), sign(null, payload, h.key));
    let digest = sha256(payload), signer = 'offline', encoding = 'ed25519-raw';
    if (change === 'unknown-signer') signer = 'attacker';
    if (change === 'invalid-retained') draft.signatures = [{ identityId: 'offline', sig: Buffer.alloc(64).toString('base64') }];
    if (change === 'stale-hash') digest = '0'.repeat(64);
    if (change === 'wrong-length') writeFileSync(h.file('signature'), Buffer.alloc(65));
    if (change === 'wrong-encoding') encoding = 'p256-der';
    if (change === 'body-edit') draft.signed.policy.name = 'changed after signing';
    writeFileSync(h.file('draft.json'), canonicalJson(draft)); await refused(attachArgs(digest, signer, encoding));
  });

  it('P01 prospective approval lookup uses only registered public SPKI and cannot grant local authority', async () => {
    const spki = createPublicKey(testKey('prospective')).export({ type: 'spki', format: 'der' }).toString('base64');
    h.registry.providers.push({ ...h.registry.providers[0], id: 'prospective', path: h.file('never-read'), publicSpkiDer: spki });
    // Provider paths must stay outside the enrolled workspace; public staging is a sibling.
    h.save(); const registry = readFileSync(h.registryFile);
    const result = await h.run([...h.initArgs(), '--approval-ref', 'prospective']);
    expect(result.response.exitCode, result.response.message).toBe(0);
    expect(parseDraft(readFileSync(h.file('draft.json'))).hostKeyId).toBe(`sha256:${sha256(Buffer.from(spki, 'base64'))}`);
    expect(result.result.localAuthority).toBe(false); expect(readFileSync(h.registryFile)).toEqual(registry);
    expect(h.registry.projects[0].approvals).toEqual([]);
  });
});

describe('P01/P06 offline base and transition invariants', () => {
  it('state-only channel drift preserves draft bytes and signatures', async () => {
    const base = await h.base();
    const result = await h.run(['trust', 'draft', 'next', ...base, '--change', 'remove-delegation', '--delegation-ref', 'research', '--expires-at', '2099-01-01T00:00:00Z', '--out', h.file('next.json')]);
    expect(result.response.exitCode, result.response.message).toBe(0);
    const draft = parseDraft(readFileSync(h.file('next.json'))), payload = trustRootSigningBytes(asRoot(draft));
    draft.signatures = [{ identityId: 'offline', sig: sign(null, payload, h.key).toString('base64') }];
    writeFileSync(h.file('next.json'), canonicalJson(draft)); const before = readFileSync(h.file('next.json'));
    const state = JSON.parse(readFileSync(h.file('state.json'), 'utf8'));
    state.trustedTime = new Date(Date.now() - 1000).toISOString();
    state.channels[channelStateKey('example/repo', 'stable')] = { namespace: 'example/repo', channel: 'stable', sequence: 1, version: 'one', artifactSha256: 'a'.repeat(64), verifiedAt: state.trustedTime };
    writeFileSync(h.file('state.json'), canonicalJson(state));
    const exported = await h.run(['trust', 'export-signing-bytes', ...base, '--draft', h.file('next.json'), '--out', h.file('payload')]);
    expect(exported.response.exitCode, exported.response.message).toBe(0);
    expect(readFileSync(h.file('payload'))).toEqual(payload); expect(readFileSync(h.file('next.json'))).toEqual(before);
  });
  it.each(['root-hash', 'root-version', 'state-hash', 'future-clock'] as const)('refuses changed base %s without publication', async change => {
    const base = await h.base();
    const next = await h.run(['trust', 'draft', 'next', ...base, '--change', 'remove-delegation', '--delegation-ref', 'research', '--expires-at', '2099-01-01T00:00:00Z', '--out', h.file('next.json')]);
    expect(next.response.exitCode).toBe(0);
    const root = JSON.parse(readFileSync(h.file('root.json'), 'utf8')), state = JSON.parse(readFileSync(h.file('state.json'), 'utf8'));
    if (change === 'root-hash' || change === 'root-version') {
      if (change === 'root-hash') root.signed.policy.name = 'modified'; else root.signed.version++;
      root.signatures = [{ identityId: 'offline', sig: sign(null, trustRootSigningBytes(root), h.key).toString('base64') }];
      writeFileSync(h.file('root.json'), canonicalJson(root)); state.rootSha256 = sha256(readFileSync(h.file('root.json'))); state.rootVersion = root.signed.version;
    }
    if (change === 'state-hash') state.rootSha256 = 'f'.repeat(64);
    if (change === 'future-clock') state.trustedTime = '2098-01-01T00:00:00Z';
    writeFileSync(h.file('state.json'), canonicalJson(state));
    await refused(['trust', 'export-signing-bytes', ...base, '--draft', h.file('next.json'), '--out', h.file('payload')]);
  });
  it('P06 a retired member rejoining needs possession over the new body', async () => {
    const root = asRoot(await h.init()), other = publicIdentity('other', 'alice', createPublicKey(testKey('other')).export({ type: 'spki', format: 'der' }));
    root.signed.identities.push(other); root.signed.root.keyIds = ['other'];
    const next = structuredClone(root); next.signed.version++; next.signed.root.keyIds = ['other', 'offline'];
    next.signatures = [{ identityId: 'other', sig: sign(null, trustRootSigningBytes(next), testKey('other')).toString('base64') }];
    expect(signatureProgress(next, root)).toMatchObject({ oldQuorum: { satisfied: true }, newQuorum: { satisfied: true }, missingPossession: ['offline'] });
    next.signatures.push({ identityId: 'offline', sig: sign(null, trustRootSigningBytes(next), h.key).toString('base64') });
    expect(signatureProgress(next, root).missingPossession).toEqual([]);
  });
  it.each(['skip-version', 'rollback-issued-at', 'identity-key', 'identity-group', 'identity-algorithm'] as const)('P06 refuses %s in externally edited next drafts', async change => {
    const base = await h.base();
    const drafted = await h.run(['trust', 'draft', 'next', ...base, '--change', 'remove-delegation', '--delegation-ref', 'research', '--expires-at', '2099-01-01T00:00:00Z', '--out', h.file('next.json')]);
    expect(drafted.response.exitCode).toBe(0);
    const draft = parseDraft(readFileSync(h.file('next.json'))), identity = draft.signed.identities[0];
    if (change === 'skip-version') draft.signed.version++;
    if (change === 'rollback-issued-at') draft.signed.issuedAt = '2026-01-01T00:00:00Z';
    if (change === 'identity-group') identity.independenceGroup = 'another-custodian';
    if (identity.kind === 'public-key' && change === 'identity-key') identity.publicKey = createPublicKey(testKey('substitute')).export({ type: 'spki', format: 'der' }).toString('base64');
    if (identity.kind === 'public-key' && change === 'identity-algorithm') identity.algorithm = 'rsa-pss-sha256';
    writeFileSync(h.file('next.json'), canonicalJson(draft));
    await refused(['trust', 'export-signing-bytes', ...base, '--draft', h.file('next.json'), '--out', h.file('no-payload')]);
  });
  it.each(['expired', 'future'] as const)('P06 %s draft inspection returns a time refusal without changing files', async time => {
    const draft = await h.init();
    draft.signed.issuedAt = time === 'expired' ? '2026-01-01T00:00:00Z' : '2098-01-01T00:00:00Z';
    draft.signed.expiresAt = time === 'expired' ? '2026-02-01T00:00:00Z' : '2099-01-01T00:00:00Z';
    draft.signed.delegations[0].notBefore = draft.signed.issuedAt; draft.signed.delegations[0].expiresAt = draft.signed.expiresAt;
    writeFileSync(h.file('draft.json'), canonicalJson(draft)); const before = treeBytes(h.home);
    const result = await h.run(['trust', 'inspect', '--file', h.file('draft.json')]);
    expect(result.response.exitCode).toBe(1); expect(result.result.status).toBe('expired'); expect(result.result.reason).toBe('SIGNATURES_REQUIRED');
    expect(result.result.independentCheck).toBe(false); expect(treeBytes(h.home)).toEqual(before);
  });
  it('P07 rotates then revokes in sequential N+1 versions, retaining retired identity and global history', async () => {
    const base = await h.base(), originalWorkspace = treeBytes(h.workspace), registry = readFileSync(h.registryFile);
    writeFileSync(h.file('successor.pub'), createPublicKey(testKey('successor')).export({ type: 'spki', format: 'der' }));
    const rotated = await h.run(['trust', 'draft', 'next', ...base, '--change', 'rotate-root-key', '--old-root-key-id', 'offline',
      '--root-key', `successor=${h.file('successor.pub')}`, '--custodian', 'successor=Alice', '--expires-at', '2099-01-01T00:00:00Z', '--out', h.file('rotate.json')]);
    expect(rotated.response.exitCode, rotated.response.message).toBe(0);
    expect((await h.attach(h.file('rotate.json'), h.file('partial.json'), h.key, 'offline', base)).response.exitCode).toBe(0);
    expect((await h.attach(h.file('partial.json'), h.file('rotated-root.json'), testKey('successor'), 'successor', base)).response.exitCode).toBe(0);
    mkdirSync(h.file('archive'), { mode: 0o700 });
    const transition = await h.text(['trust', 'update', ...base, '--next', h.file('rotated-root.json'), '--archive-dir', h.file('archive')]);
    expect(transition.exitCode, transition.message).toBe(0);
    writeFileSync(h.file('root.json'), readFileSync(h.file('rotated-root.json')));
    const at = new Date().toISOString(), keyId = parseDraft(readFileSync(h.file('draft.json'))).hostKeyId!;
    const revoked = await h.run(['trust', 'draft', 'next', ...base, '--change', 'revoke-host-key', '--key-id', keyId,
      '--effective-at', at, '--compromised-from', '2026-01-01T00:00:00Z', '--reason', 'synthetic compromise', '--expires-at', '2099-01-01T00:00:00Z', '--out', h.file('revoke.json')]);
    expect(revoked.response.exitCode, revoked.response.message).toBe(0);
    const draft = parseDraft(readFileSync(h.file('revoke.json')));
    expect(draft.signed.version).toBe(3); expect(draft.signed.identities.map(i => i.id)).toContain('offline');
    expect(draft.signed.revocations[0]).toMatchObject({ keyId, scope: { assetTypes: ['authorization-grant'], namespaces: ['*'], channels: ['*'] } });
    expect((await h.attach(h.file('revoke.json'), h.file('revoked-root.json'), testKey('successor'), 'successor', base)).response.exitCode).toBe(0);
    expect(treeBytes(h.workspace)).toEqual(originalWorkspace); expect(readFileSync(h.registryFile)).toEqual(registry);
  });
});

describe('P03 inspection and P11 hostile public input', () => {
  it('digest-matched YAML supplies the display name and mismatched YAML refuses without writes', async () => {
    await h.init(); await h.attach();
    const result = await h.run(['trust', 'inspect', '--file', h.file('root.json'), '--role-file', h.file('role.yaml')]);
    expect(result.response.exitCode).toBe(0); expect(result.result.authoring!.report.authorities[0].roleName).toBe('research');
    writeFileSync(h.file('role.yaml'), readFileSync(h.file('role.yaml'), 'utf8') + '# changed\n');
    await refused(['trust', 'inspect', '--file', h.file('root.json'), '--role-file', h.file('role.yaml')]);
  });
  it('bytes text leads with authority, then digest, payload, unavailable signatures and own-key advice', async () => {
    const draft = await h.init(); writeFileSync(h.file('payload'), trustRootSigningBytes(asRoot(draft)));
    const response = await h.text(['trust', 'inspect', '--signing-bytes', h.file('payload')]);
    expect(response.exitCode, response.message).toBe(0);
    const text = response.message!;
    const positions = ['Key ', 'Role digest:', 'Payload SHA-256:', 'Signatures and final trust file fingerprint are unavailable', 'root-members:', 'No independent check.', 'Next:'].map(value => text.indexOf(value));
    expect(positions.every(index => index >= 0)).toBe(true); expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(text).toContain('Each signer must compare their own public fingerprint');
    expect(text.split('No independent check.')).toHaveLength(2); expect(text).not.toContain('BEGIN PUBLIC KEY');
  });
  it('P03 default text hides raw role scope strings while --show-scopes reveals them', async () => {
    await h.init(); await h.attach(); const before = treeBytes(h.home);
    const plain = await h.text(['trust', 'inspect', '--file', h.file('root.json')]);
    const details = await h.text(['trust', 'inspect', '--file', h.file('root.json'), '--show-scopes']);
    expect(plain.exitCode).toBe(0); expect(details.exitCode).toBe(0); expect(treeBytes(h.home)).toEqual(before);
    expect(details.message).toContain('role.tool.'); expect(plain.message).not.toContain('role.tool.');
  });
  it('P03 file text leads with the digest-matched role name and shows final fingerprint before payload details', async () => {
    await h.init(); await h.attach(); const before = treeBytes(h.home);
    const response = await h.text(['trust', 'inspect', '--file', h.file('root.json'), '--role-file', h.file('role.yaml')]);
    expect(response.exitCode).toBe(0); expect(treeBytes(h.home)).toEqual(before);
    expect(response.message!.split('\n')[0]).toContain('research');
    expect(response.message!.indexOf('Trust file fingerprint:')).toBeLessThan(response.message!.indexOf('Payload SHA-256:'));
  });
  it.each(['ed-private-pem', 'ed-private-der', 'ec-private-pem', 'ec-private-der', 'openssh', 'ssh-public', 'multiple-pem', 'key-oversize', 'yaml-oversize'] as const)('P11 refuses mislabeled %s without leaking or changing files', async kind => {
    const key = kind.startsWith('ec') ? p256Key() : h.key;
    let data: Buffer = Buffer.from('-----BEGIN OPENSSH PRIVATE KEY-----\nCANARY\n-----END OPENSSH PRIVATE KEY-----');
    if (kind.endsWith('private-pem')) data = Buffer.from(key.export({ format: 'pem', type: 'pkcs8' }));
    if (kind.endsWith('private-der')) data = key.export({ format: 'der', type: 'pkcs8' });
    if (kind === 'ssh-public') data = Buffer.from('ssh-ed25519 AAAACANARY');
    if (kind === 'multiple-pem') { const pem = createPublicKey(key).export({ format: 'pem', type: 'spki' }); data = Buffer.from(pem + pem); }
    if (kind === 'key-oversize') data = Buffer.alloc(16385, 65);
    writeFileSync(h.file(kind === 'yaml-oversize' ? 'role.yaml' : 'root.pub'), kind === 'yaml-oversize' ? Buffer.alloc(65537, 65) : data);
    await refused(h.initArgs());
    const response = await h.text(h.initArgs()); expect(response.message).not.toContain('CANARY');
    expect(response.message).not.toContain(data.toString('base64'));
  });
  it.each(['invalid-utf8', 'deep', 'duplicate', 'prototype', 'oversize-signature'] as const)('P11 refuses %s on public routes without writes', async kind => {
    const draft = await h.init(), payload = trustRootSigningBytes(asRoot(draft));
    if (kind === 'oversize-signature') { writeFileSync(h.file('signature'), Buffer.alloc(1025)); await refused(attachArgs(sha256(payload))); return; }
    const value = kind === 'invalid-utf8' ? Buffer.from([0xc0, 0xaf]) : Buffer.from(kind === 'deep' ? '['.repeat(34) + '0' + ']'.repeat(34) : kind === 'duplicate' ? '{"signed":1,"signed":2}' : '{"constructor":{}}');
    writeFileSync(h.file('bad'), value); await refused(['trust', 'inspect', '--file', h.file('bad')]);
  });
  it('P11 rejects a sparse root exceeding 32 MiB before allocating its input buffer', async () => {
    const fd = openSync(h.file('huge-root'), 'wx', 0o600);
    try { ftruncateSync(fd, 32 * 1024 * 1024 + 1); } finally { closeSync(fd); }
    const protectedBefore = treeBytes(h.workspace), registry = readFileSync(h.registryFile), names = readdirSync(h.staging);
    const alloc = vi.spyOn(Buffer, 'alloc');
    const result = await h.run(['trust', 'inspect', '--file', h.file('huge-root')]);
    expect(result.response.exitCode).toBe(2); expect(result.result.reason).toBe('INVALID_AUTHORING_INPUT');
    expect(result.result.independentCheck).toBe(false); expect(alloc.mock.calls.some(([length]) => length >= 32 * 1024 * 1024)).toBe(false);
    expect(treeBytes(h.workspace)).toEqual(protectedBefore); expect(readFileSync(h.registryFile)).toEqual(registry); expect(readdirSync(h.staging)).toEqual(names);
  });
  it('P11 hardlinked public input cannot alias a protected file', async () => {
    await h.init(); await h.attach(); linkSync(h.file('root.json'), h.file('alias'));
    await refused(['trust', 'inspect', '--file', h.file('alias')]);
  });
  it('P11 unsafe publication parent refuses without creating output', async () => {
    await h.init(); chmodSync(h.staging, 0o777);
    await refused(['trust', 'export-signing-bytes', '--draft', h.file('draft.json'), '--out', h.file('payload')]);
  });
  it.each(['group-parent', 'other-parent', 'group-ancestor', 'other-ancestor', 'foreign-owner', 'symlink-parent'] as const)(
    'P11 refuses %s without creating an output', async kind => {
      await h.init(); mkdirSync(h.file('safe'), { mode: 0o700 });
      let out = h.file('safe/payload');
      if (kind === 'group-parent') chmodSync(h.file('safe'), 0o720);
      if (kind === 'other-parent') chmodSync(h.file('safe'), 0o702);
      if (kind === 'group-ancestor') chmodSync(h.staging, 0o720);
      if (kind === 'other-ancestor') chmodSync(h.staging, 0o702);
      if (kind === 'symlink-parent') { symlinkSync(h.file('safe'), h.file('alias')); out = h.file('alias/payload'); }
      if (kind === 'foreign-owner') {
        const lstat = runtime.fs.lstatSync;
        vi.spyOn(runtime.fs, 'lstatSync').mockImplementation((path, ...options) => {
          const stat = lstat(path, ...options);
          return String(path) === h.staging ? new Proxy(stat, { get(target, key) { return key === 'uid' ? process.getuid!() + 1 : Reflect.get(target, key); } }) : stat;
        });
      }
      await refused(['trust', 'export-signing-bytes', '--draft', h.file('draft.json'), '--out', out]);
    });
  it('P02 refuses custodian groups that differ only by case or edge spaces (operator decision 2026-12-17)', async () => {
    // The frozen quorum counter counts raw labels, so near-duplicate groups are refused rather than normalized.
    const f = legacyTrust('ed25519'); const root = f.root;
    root.signed.identities[0].independenceGroup = 'Joe'; root.signed.identities[1].independenceGroup = 'joe ';
    root.signed.identities.push(publicIdentity('alice', 'alice', createPublicKey(testKey('alice')).export({ type: 'spki', format: 'der' })));
    root.signed.root.keyIds = ['root', 'operator@example.test', 'alice']; root.signed.root.threshold = 2;
    f.signBody(root); root.signatures.push({ identityId: 'alice', sig: sign(null, trustRootSigningBytes(root), testKey('alice')).toString('base64') });
    writeFileSync(h.file('legacy.json'), canonicalJson(root)); const before = treeBytes(h.home);
    const { response, result } = await h.run(['trust', 'inspect', '--file', h.file('legacy.json')]);
    expect(treeBytes(h.home)).toEqual(before); expect(response.exitCode, response.message).not.toBe(0);
    expect(response.exitCode).toBe(2); expect(result.reason).toBe('INVALID_AUTHORING_INPUT'); expect(result.authoring).toBeNull();
    const plain = await h.text(['trust', 'inspect', '--file', h.file('legacy.json')]);
    expect(plain.exitCode).toBe(2); expect(treeBytes(h.home)).toEqual(before);
    expect(plain.message).toContain('Invalid custodian labels: '); expect(plain.message).toContain('"Joe"'); expect(plain.message).toContain('"joe "');
    expect(plain.message).toContain('distinct labels must not collide after case folding');
  });
});
