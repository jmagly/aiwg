import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, statSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { artifactVerifyHandler } from '../../../src/cli/handlers/artifact-verify.js';
import { bootstrapTrustRoot, canonicalJson, parseTrustRoot, sha256, trustRootSigningBytes, publicKeyFingerprint,
  type ArtifactTrustRoot } from '../../../src/security/artifact-trust.js';
import { asRoot, parseDraft, publicIdentity, signatureProgress, validateAuthoringBody, validateNextBody, validateSignatureEncoding } from '../../../src/security/trust-authoring.js';
import { parsePublicJson, readPublicFile, publishPublicFile, utcDate } from '../../../src/security/trust-public-io.js';
import { publicArtifactResult, readArtifactResult } from '../../../src/security/artifact-result.js';
import { prepareAdoptionRenewal } from '../../../src/config/adoption-renewal.js';
import { canonicalHitlAction } from '../../../src/policy/hitl-check.js';
import { validHitlAction } from '../../../src/policy/hitl-validation.js';
import { validateRegistry, validateShape } from '../../../src/effects/host-registry/schema.mjs';
import { directoryIdentity } from '../../../src/effects/host-registry/identity.mjs';
import { runtime } from '../../../src/effects/host-registry/runtime.mjs';
import { readPublicHostContext } from '../../../src/security/trust-host-read.mjs';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import type { HostRegistry } from '../../../src/effects/host-registry/schema-types.js';

let home: string, workspace: string, staging: string, registryFile: string, restore: () => void;
let registry: HostRegistry;
const rootKey = generateKeyPairSync('ed25519'), hostKey = generateKeyPairSync('ed25519');
const der = (key: typeof rootKey.publicKey) => key.export({ format: 'der', type: 'spki' });
const expires = '2099-01-01T00:00:00Z';
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'trust-authoring-'));
  restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  workspace = join(home, 'workspace'); staging = join(home, 'public');
  mkdirSync(join(workspace, '.aiwg/security'), { recursive: true }); mkdirSync(staging, { mode: 0o700 });
  const security = join(home, '.config/aiwg/security'); mkdirSync(security, { recursive: true, mode: 0o700 });
  registryFile = join(security, 'key-registry.json');
  registry = { schemaVersion: 'aiwg.host-key-registry.v1', revision: 1, tools: [], credentialInputs: [], jevRefusals: [], tombstones: [],
    providers: [{ id: 'routine', kind: 'file', path: join(home, 'never-read-private-key'), encoding: 'legacy-auto', access: 'managed',
      publicSpkiDer: der(hostKey.publicKey).toString('base64'), interaction: 'none', qualification: null, escrowLocations: [] }],
    projects: [{ id: 'fixture', workspace: directoryIdentity(workspace), gitDir: null, artifactRoot: directoryIdentity(join(workspace, '.aiwg')),
      tenant: 'local', project: 'effects/project', routine: { custom: { providerRef: 'routine' } },
      approvals: [], retiredApprovals: [], acceptedRoot: null, approvalPolicy: 'legacy-bound', adminPolicy: 'terminal-or-grant',
      ceilingPreimages: [], formatFloors: [{ subsystem: 'custom', minimumGrantVersion: 1, minimumBundleVersion: 1, v3RecordVersion: 1 }],
      archivedTrust: [], dormantSubsystems: ['review', 'job', 'delivery'] }] };
  saveRegistry();
  writeFileSync(join(staging, 'root.pub'), der(rootKey.publicKey));
  writeFileSync(join(staging, 'role.yaml'), readFileSync('agentic/code/frameworks/ops-complete/templates/roles/research.yaml', 'utf8') + '    allowed_paths: [docs]\n');
});
afterEach(() => { restore(); rmSync(home, { force: true, recursive: true }); });
function saveRegistry() { validateRegistry(registry); writeFileSync(registryFile, JSON.stringify(registry), { mode: 0o600 }); }
function file(name: string) { return join(staging, name); }
async function run(...args: string[]) {
  const response = await artifactVerifyHandler.execute({ args: [...args, '--json'], rawArgs: [], cwd: workspace, frameworkRoot: workspace });
  const result = JSON.parse(response.message!);
  if (result.schemaVersion === 'aiwg.host-key-result.v1') validateShape('output', result);
  return { response, result };
}
async function init(extra: string[] = []) {
  const args = ['trust', 'draft', 'init', '--out', file('draft.json'), '--root-key', `root-joe=${file('root.pub')}`,
    '--custodian', 'root-joe=Joe', '--principal', 'joe', '--role-file', file('role.yaml'), '--agent', 'researcher',
    '--repo', 'roles/repo', '--environment', 'local', '--expires-at', expires, ...extra];
  const result = await run(...args);
  if (result.response.exitCode) {
    const explanation = await artifactVerifyHandler.execute({ args: [...args, '--dry-run'], rawArgs: [], cwd: workspace, frameworkRoot: workspace });
    throw new Error(explanation.message);
  }
  expect(result.response.exitCode, result.response.message).toBe(0);
  return parseDraft(readFileSync(file('draft.json')));
}
async function finalize(draftFile: string, out = file('root.json'), signer = rootKey, identity = 'root-joe', base: string[] = []) {
  const draft = parseDraft(readFileSync(draftFile));
  const bytes = trustRootSigningBytes(asRoot(draft));
  writeFileSync(file('sig.bin'), sign(null, bytes, signer.privateKey));
  return run('trust', 'attach-signature', '--draft', draftFile, '--out', out, '--identity-id', identity,
    '--signature-file', file('sig.bin'), '--signature-encoding', 'ed25519-raw', '--payload-sha256', sha256(bytes), ...base);
}
function snapshot(paths: string[]) {
  return paths.map(path => { const s = statSync(path); return [path, sha256(readFileSync(path)), s.mtimeMs, s.ctimeMs, s.ino]; });
}

describe('public authoring and cryptographic round trip', () => {
  it('initializes, exports exact bytes, attaches an external signature and verifies the root', async () => {
    const draft = await init();
    expect(draft.signed.root.threshold).toBe(1);
    const exported = await run('trust', 'export-signing-bytes', '--draft', file('draft.json'), '--out', file('payload.bin'));
    expect(exported.response.exitCode, exported.response.message).toBe(0);
    expect(readFileSync(file('payload.bin'))).toEqual(trustRootSigningBytes(asRoot(draft)));
    expect(readFileSync(file('payload.bin')).at(-1)).toBe('}'.charCodeAt(0));
    const attached = await finalize(file('draft.json'));
    expect(attached.response.exitCode, attached.response.message).toBe(0);
    expect(attached.result.authoring.createdOutput.kind).toBe('root');
    const bytes = readFileSync(file('root.json'));
    expect(bootstrapTrustRoot(bytes, sha256(bytes)).authorizedIdentities).toEqual(['root-joe']);
    expect(attached.result).toMatchObject({ localAuthority: false, independentCheck: false, earlierApprovalsPreserved: true });
    expect(attached.result.authoring.finalFingerprint).toBe(`sha256:${sha256(bytes)}`);
    for (const path of ['draft.json', 'payload.bin', 'root.json']) expect(statSync(file(path)).mode & 0o777).toBe(0o600);
  });
  it('inspects bytes without inventing signatures, old quorum, agent or final-file fingerprint', async () => {
    const draft = await init(); writeFileSync(file('payload.bin'), trustRootSigningBytes(asRoot(draft)));
    const inspected = await run('trust', 'inspect', '--signing-bytes', file('payload.bin'), '--show-scopes');
    expect(inspected.response.exitCode, inspected.response.message).toBe(0);
    expect(inspected.result.authoring).toMatchObject({ finalFingerprint: null, progress: null, signaturesAvailable: false, inputKind: 'signing-bytes' });
    expect(inspected.result.rootSha256).toBeNull();
    expect(inspected.result.authoring.report.authorities[0]).toMatchObject({ agent: null, roleName: null });
    expect(inspected.result.authoring.rawScopes).not.toBeNull();
    writeFileSync(file('lf.bin'), Buffer.concat([trustRootSigningBytes(asRoot(draft)), Buffer.from('\n')]));
    expect((await run('trust', 'inspect', '--signing-bytes', file('lf.bin'))).response.exitCode).toBe(2);
    expect((await run('trust', 'inspect', '--signing-bytes', file('draft.json'))).response.exitCode).toBe(2);
  });
  it('authors administrative authority with the host-frozen project and explicit ceilings', async () => {
    const draft = await init(['--admin-delegation-ref', 'maintenance', '--admin-resource', 'host:effect-key-registry',
      '--admin-resource', '.aiwg/security/artifact-trust-root.json']);
    const admin = draft.signed.delegations.find(entry => entry.id === 'maintenance')!;
    expect(admin.scope.namespaces).toEqual(['effects/project']);
    expect(admin.authorizationScope?.repos).toEqual(['effects/project']);
    expect(draft.signed.root.scope.namespaces).toEqual(['roles/repo', 'effects/project']);
    expect(draft.signed.root.authorizationScope?.resources).toContain('role:*');
  });
  it('prefers a separate principal+tier approval tuple over the routine provider', async () => {
    const approval = generateKeyPairSync('ed25519');
    registry.providers.push({ ...registry.providers[0], id: 'approval', path: join(home, 'never-read-approval'), publicSpkiDer: der(approval.publicKey).toString('base64') });
    registry.projects[0].approvals.push({ principal: 'joe', tier: 'standard', mode: 'independent', providerRef: 'approval',
      publicSpkiDer: der(approval.publicKey).toString('base64'), delegationIds: ['research'] }); saveRegistry();
    const draft = await init();
    expect(draft.hostKeyId).toBe(`sha256:${sha256(der(approval.publicKey))}`);
  });
  it('rejects stale payload hashes, wrong bytes, duplicate signatures and changed YAML', async () => {
    const draft = await init();
    writeFileSync(file('sig.bin'), sign(null, Buffer.from('wrong'), rootKey.privateKey));
    const args = ['trust', 'attach-signature', '--draft', file('draft.json'), '--out', file('no.json'), '--identity-id', 'root-joe',
      '--signature-file', file('sig.bin'), '--signature-encoding', 'ed25519-raw', '--payload-sha256'];
    expect((await run(...args, '0'.repeat(64))).response.exitCode).toBe(2);
    expect((await run(...args, sha256(trustRootSigningBytes(asRoot(draft))))).response.exitCode).toBe(2);
    draft.signatures = [{ identityId: 'root-joe', sig: sign(null, trustRootSigningBytes(asRoot(draft)), rootKey.privateKey).toString('base64') }];
    draft.signatures.push(draft.signatures[0]);
    expect(() => signatureProgress(asRoot(draft))).toThrow('Duplicate');
    writeFileSync(file('role.yaml'), readFileSync(file('role.yaml'), 'utf8') + '\n# changed\n');
    expect((await run('trust', 'export-signing-bytes', '--draft', file('draft.json'), '--out', file('no.bin'))).response.exitCode).toBe(2);
  });
  it('requires genesis possession from every member, even when the threshold is one', async () => {
    const other = generateKeyPairSync('ed25519'); writeFileSync(file('other.pub'), der(other.publicKey));
    const draft = await init(['--root-key', `root-other=${file('other.pub')}`, '--custodian', 'root-other=Alice', '--root-threshold', '1']);
    const first = await finalize(file('draft.json'), file('partial.json'));
    expect(first.response.exitCode, first.response.message).toBe(0);
    expect(first.result.status).toBe('draft');
    expect(first.result.authoring.progress.missingPossession).toEqual(['root-other']);
    const second = await finalize(file('partial.json'), file('complete.json'), other, 'root-other');
    expect(second.response.exitCode, second.response.message).toBe(0);
    expect(second.result.authoring.createdOutput.kind).toBe('root');
    expect(draft.signed.root.threshold).toBe(1);
  });
  it('requires old quorum, new quorum and joining possession independently for A/B/C to A/B/D', async () => {
    const initial = asRoot(await init());
    const b = generateKeyPairSync('ed25519'), c = generateKeyPairSync('ed25519'), d = generateKeyPairSync('ed25519');
    initial.signed.identities.push(publicIdentity('root-b', 'bob', der(b.publicKey)), publicIdentity('root-c', 'charlie', der(c.publicKey)));
    initial.signed.root = { ...initial.signed.root, keyIds: ['root-joe', 'root-b', 'root-c'], threshold: 2 };
    const candidate = structuredClone(initial); candidate.signed.version = 2;
    candidate.signed.identities.push(publicIdentity('root-d', 'dana', der(d.publicKey)));
    candidate.signed.root.keyIds = ['root-joe', 'root-b', 'root-d'];
    const signatures = { 'root-joe': rootKey, 'root-b': b, 'root-d': d };
    const progress = (...ids: Array<keyof typeof signatures>) => {
      candidate.signatures = ids.map(identityId => ({ identityId, sig: sign(null, trustRootSigningBytes(candidate), signatures[identityId].privateKey).toString('base64') }));
      return signatureProgress(candidate, initial);
    };
    expect(progress('root-joe', 'root-b')).toMatchObject({ oldQuorum: { satisfied: true }, newQuorum: { satisfied: true }, missingPossession: ['root-d'] });
    expect(progress('root-joe', 'root-d')).toMatchObject({ oldQuorum: { satisfied: false }, newQuorum: { satisfied: true }, missingPossession: [] });
    expect(progress('root-joe', 'root-b', 'root-d')).toMatchObject({ oldQuorum: { satisfied: true }, newQuorum: { satisfied: true }, missingPossession: [] });
  });
  it('authors N+1 rotation retaining retired identity, requiring old and joining signatures', async () => {
    await init(); await finalize(file('draft.json'));
    const current = readFileSync(file('root.json'));
    writeFileSync(file('state.json'), JSON.stringify(bootstrapTrustRoot(current, sha256(current)).state));
    const other = generateKeyPairSync('ed25519'); writeFileSync(file('other.pub'), der(other.publicKey));
    const base = ['--current', file('root.json'), '--state', file('state.json')];
    const next = await run('trust', 'draft', 'next', ...base, '--out', file('next.json'), '--change', 'rotate-root-key',
      '--old-root-key-id', 'root-joe', '--root-key', `root-other=${file('other.pub')}`, '--custodian', 'root-other=Alice', '--expires-at', expires);
    expect(next.response.exitCode, next.response.message).toBe(0);
    const partial = await finalize(file('next.json'), file('partial.json'), rootKey, 'root-joe', base);
    expect(partial.result.authoring.progress).toMatchObject({ oldQuorum: { satisfied: true }, newQuorum: { satisfied: false }, missingPossession: ['root-other'] });
    expect((await run(...partial.result.remediationArgv.slice(2).filter((arg: string) => arg !== '--json'))).response.exitCode).toBe(0);
    const complete = await finalize(file('partial.json'), file('next-root.json'), other, 'root-other', base);
    expect(complete.response.exitCode, complete.response.message).toBe(0);
    const root = parseTrustRoot(readFileSync(file('next-root.json')));
    expect(root.signed.root.keyIds).toEqual(['root-other']);
    expect(root.signed.identities.map(identity => identity.id)).toContain('root-joe');
  });
  it('authors append-only global revocation, refusing root keys and inverted windows', async () => {
    const draft = await init(); await finalize(file('draft.json'));
    const bytes = readFileSync(file('root.json')); writeFileSync(file('state.json'), JSON.stringify(bootstrapTrustRoot(bytes, sha256(bytes)).state));
    const base = ['--current', file('root.json'), '--state', file('state.json')];
    const revocation = await run('trust', 'draft', 'next', ...base, '--change', 'revoke-host-key', '--out', file('revoked.json'), '--expires-at', expires,
      '--key-id', draft.hostKeyId!, '--effective-at', '2026-01-02T00:00:00Z', '--compromised-from', '2026-01-01T00:00:00Z', '--reason', 'compromised');
    expect(revocation.response.exitCode, revocation.response.message).toBe(0);
    const next = parseDraft(readFileSync(file('revoked.json')));
    expect(next.signed.revocations[0]).toMatchObject({ scope: { namespaces: ['*'], channels: ['*'], assetTypes: ['authorization-grant'] }, keyId: draft.hostKeyId });
    const altered = structuredClone(next.signed); altered.identities[0].independenceGroup = 'other';
    expect(() => validateNextBody(asRoot(draft), altered)).toThrow('immutable');
    const rooted = await run('trust', 'draft', 'next', ...base, '--change', 'revoke-host-key', '--out', file('bad.json'), '--expires-at', expires,
      '--key-id', `sha256:${publicKeyFingerprint(draft.signed.identities[0].publicKey)}`, '--effective-at', '2026-01-02T00:00:00Z', '--compromised-from', '2026-01-01T00:00:00Z', '--reason', 'compromised');
    expect(rooted.response.exitCode).toBe(2);
  });
  it('requires a complete ceiling edit and keeps unrelated policy intact', async () => {
    const draft = await init(); await finalize(file('draft.json'));
    const bytes = readFileSync(file('root.json')); writeFileSync(file('state.json'), JSON.stringify(bootstrapTrustRoot(bytes, sha256(bytes)).state));
    const base = ['trust', 'draft', 'next', '--current', file('root.json'), '--state', file('state.json'), '--change', 'change-root-ceiling', '--out', file('ceiling.json'), '--expires-at', expires];
    expect((await run(...base, '--ceiling-resource', '*')).response.exitCode).toBe(2);
    const expanded = await run(...base, ...['asset-type', 'namespace', 'channel', 'category', 'repo', 'environment', 'resource'].flatMap(dimension => [`--ceiling-${dimension}`, '*']), '--ceiling-tier', 'standard');
    expect(expanded.response.exitCode, expanded.response.message).toBe(0);
    expect(parseDraft(readFileSync(file('ceiling.json'))).signed.policy).toEqual(draft.signed.policy);
  });
  it('adds, replaces and removes one delegation without changing unrelated authority', async () => {
    await init(); await finalize(file('draft.json'));
    const bytes = readFileSync(file('root.json')); writeFileSync(file('state.json'), JSON.stringify(bootstrapTrustRoot(bytes, sha256(bytes)).state));
    const base = ['trust', 'draft', 'next', '--current', file('root.json'), '--state', file('state.json'), '--expires-at', expires];
    const roleFlags = ['--principal', 'joe', '--role-file', file('role.yaml'), '--agent', 'second-agent', '--repo', 'roles/repo', '--environment', 'local'];
    const added = await run(...base, '--change', 'add-delegation', '--delegation-ref', 'second', ...roleFlags, '--out', file('added.json'));
    expect(added.response.exitCode, added.response.message).toBe(0);
    expect(parseDraft(readFileSync(file('added.json'))).signed.delegations.map(entry => entry.id)).toEqual(['research', 'second']);
    const replaced = await run(...base, '--change', 'replace-delegation', '--delegation-ref', 'research', ...roleFlags, '--out', file('replaced.json'));
    expect(replaced.response.exitCode, replaced.response.message).toBe(0);
    const removed = await run(...base, '--change', 'remove-delegation', '--delegation-ref', 'research', '--out', file('removed.json'));
    expect(removed.response.exitCode, removed.response.message).toBe(0);
    expect(parseDraft(readFileSync(file('removed.json'))).signed.delegations).toEqual([]);
  });
  it('rejects unknown/duplicate/missing options before opening inputs and never overwrites outputs', async () => {
    for (const flags of [['--out', file('no'), '--out', file('other')], ['--unknown', file('no')], ['--out', '--root-key']]) {
      const response = await run('trust', 'draft', 'init', ...flags);
      expect(response.response.exitCode).toBe(2);
      expect(readdirSync(staging)).toEqual(['role.yaml', 'root.pub']);
    }
    await init();
    const before = readFileSync(file('draft.json'));
    const duplicate = await run('trust', 'export-signing-bytes', '--draft', file('draft.json'), '--out', file('draft.json'));
    expect(duplicate.response.exitCode).toBe(2); expect(readFileSync(file('draft.json'))).toEqual(before);
  });
  it('reports a legacy root with unidentified signatures without claiming local authority', async () => {
    await init(); await finalize(file('draft.json'));
    const root = parseTrustRoot(readFileSync(file('root.json')));
    delete root.signatures[0].identityId;
    writeFileSync(file('legacy.json'), JSON.stringify(root));
    const inspected = await run('trust', 'inspect', '--file', file('legacy.json'));
    expect(inspected.response.exitCode, inspected.response.message).toBe(0);
    expect(inspected.result.authoring.progress.newQuorum.satisfied).toBe(true);
    expect(inspected.result.localAuthority).toBe(false);
  });
});

describe('public safety and v2 readers', () => {
  it.each(['{"a":1,"a":2}', '{"__proto__":1}', '{"n":9007199254740992}', '\ufeff{}', '{"a":"\\ud800"}', '[[['])('rejects ambiguous JSON %s', input => {
    expect(() => parsePublicJson(Buffer.from(input))).toThrow();
  });
  it.each(['2026-02-30T00:00:00Z', '2026-01-01', '2026-01-01T00:00:00+00:00', '2026-01-01T24:00:00Z'])('rejects invalid UTC %s', date => expect(() => utcDate(date)).toThrow());
  it('rejects private PEM, unknown curves, oversized files, symlinks and output overwrite', () => {
    const privatePem = rootKey.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    expect(() => publicIdentity('offline', 'joe', Buffer.from(privatePem))).toThrow('Only public SPKI');
    expect(() => publicIdentity('offline', 'joe', der(generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).publicKey))).toThrow('Authoring supports');
    expect(() => publicIdentity('offline', 'joe', der(generateKeyPairSync('ec', { namedCurve: 'prime256v1', paramEncoding: 'explicit' }).publicKey))).toThrow('Authoring supports');
    writeFileSync(file('big'), '12345'); expect(() => readPublicFile(file('big'), 4)).toThrow();
    symlinkSync(file('root.pub'), file('link')); expect(() => readPublicFile(file('link'))).toThrow();
    publishPublicFile(file('out'), Buffer.from('one')); expect(() => publishPublicFile(file('out'), Buffer.from('two'))).toThrow();
    expect(readFileSync(file('out'), 'utf8')).toBe('one');
  });
  it('accepts P-256 DER and rejects P1363, nonminimal integers, wrong encoding and trailing bytes', () => {
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const identity = publicIdentity('p256', 'alice', der(pair.publicKey));
    const payload = Buffer.from('exact bytes'), signature = sign('sha256', payload, pair.privateKey);
    expect(() => validateSignatureEncoding(identity, signature, 'p256-der')).not.toThrow();
    for (const bad of [Buffer.concat([signature, Buffer.from([0])]), Buffer.alloc(64), Buffer.from([0x30, 6, 2, 1, 0, 2, 1, 1])]) {
      expect(() => validateSignatureEncoding(identity, bad, 'p256-der')).toThrow();
    }
    expect(() => validateSignatureEncoding(identity, signature, 'ed25519-raw')).toThrow();
  });
  it('reads historical v1 and current v2 results; omits persistence instructions and preserves exempt exit zero', () => {
    const old = { schemaVersion: 'aiwg.verify.result.v1', status: 'policy-exempt', exitCode: 20,
      artifact: { name: 'test', sha256: 'a'.repeat(64) }, identities: [], diagnostics: [{ code: 'EXEMPT', message: 'test' }] } as const;
    expect(readArtifactResult(old)).toEqual(old);
    const next = publicArtifactResult({ ...old, diagnostics: [...old.diagnostics], identities: [] }, 'public-read-only', true);
    expect(readArtifactResult(next)).toMatchObject({ exitCode: 0, localAuthority: false, independentCheck: false });
    expect(next).not.toHaveProperty('nextState');
    expect(() => readArtifactResult({ ...next, nextState: {} })).toThrow();
    expect(() => readArtifactResult({ ...next, schemaVersion: 'aiwg.verify.result.v3' })).toThrow();
  });
  it('reads v2 renewal actions and preserves typed host resources during canonicalization', async () => {
    const renewal = JSON.parse(readFileSync('test/fixtures/host-registry/schema/valid-renewal-action.json', 'utf8'));
    expect(validHitlAction(renewal)).toBe(true);
    expect(await canonicalHitlAction(workspace, renewal)).toEqual(renewal);
    expect(await canonicalHitlAction(workspace, { ...renewal, category: 'repo.read', policyRenewal: undefined })).toBeNull();
    expect(validHitlAction({ ...renewal, policyRenewal: { ...renewal.policyRenewal, unknown: true } })).toBe(false);
    expect(validHitlAction({ ...renewal, category: 'repo.read' })).toBe(false);
  });
  it('refuses date-only preparation without explicit complete source groups', async () => {
    await expect(prepareAdoptionRenewal([])).rejects.toThrow('complete renewal source groups');
  });
  it('does not create lock files when reading public host context', () => {
    const before = snapshot([registryFile]);
    expect(readPublicHostContext(workspace)?.project.id).toBe('fixture');
    expect(snapshot([registryFile])).toEqual(before);
    expect(readdirSync(join(home, '.config/aiwg/security'))).toEqual(['key-registry.json']);
  });
  it('validates unsigned bodies without adding fake signatures', async () => {
    const draft = await init();
    expect(() => validateAuthoringBody(draft.signed)).not.toThrow();
    expect(draft.signatures).toEqual([]);
    const invalid = structuredClone(draft.signed); invalid.root.threshold = 2;
    expect(() => validateAuthoringBody(invalid)).toThrow();
  });
  it('keeps public byte inspection available on Windows without consulting registry metadata', async () => {
    const draft = await init(); writeFileSync(file('payload.bin'), trustRootSigningBytes(asRoot(draft)));
    const platform = runtime.platform; runtime.platform = () => 'win32';
    writeFileSync(registryFile, 'malformed');
    try {
      const inspected = await run('trust', 'inspect', '--signing-bytes', file('payload.bin'));
      expect(inspected.response.exitCode, inspected.response.message).toBe(0);
    } finally { runtime.platform = platform; }
  });
  it('redacts worker output and does not use a present-empty worker marker as a registry capability', async () => {
    const draft = await init(); writeFileSync(file('payload.bin'), trustRootSigningBytes(asRoot(draft)));
    const previous = process.env.AIWG_ROLE_BOUNDARY; process.env.AIWG_ROLE_BOUNDARY = '';
    try {
      const inspected = await run('trust', 'inspect', '--signing-bytes', file('payload.bin'));
      expect(inspected.response.exitCode, inspected.response.message).toBe(0);
      expect(inspected.result).toMatchObject({ redacted: true, remediationArgv: [], adoptArgv: [], administrativePaths: [] });
      expect(() => readPublicHostContext(workspace)).toThrow('ROLE_BOUNDARY_HOST_AUTHORITY_UNAVAILABLE');
    } finally {
      if (previous === undefined) delete process.env.AIWG_ROLE_BOUNDARY; else process.env.AIWG_ROLE_BOUNDARY = previous;
    }
  });
});

describe('core administrative authoring repair routes', () => {
  it('initializes an administrative-only root without requiring an unrelated role file', async () => {
    const result = await run('trust', 'draft', 'init', '--out', file('admin-only.json'), '--root-key', `root-joe=${file('root.pub')}`, '--custodian', 'root-joe=Joe',
      '--admin-principal', 'maintenance-joe', '--admin-delegation-ref', 'maintenance', '--admin-resource', 'host:effect-key-registry', '--expires-at', expires);
    expect(result.response.exitCode, result.response.message).toBe(0);
    const draft = parseDraft(readFileSync(file('admin-only.json')));
    expect(draft.roleInputs).toEqual([]); expect(draft.signed.delegations).toHaveLength(1);
    expect(draft.signed.delegations[0].authorizationScope!.tiers).toEqual(['administrative']);
  });
  it('authors next administrative additions while preserving unrelated role and policy fields', async () => {
    const draft = await init(['--admin-delegation-ref', 'maintenance', '--admin-resource', 'host:effect-key-registry']);
    await finalize(file('draft.json'));
    writeFileSync(file('state.json'), canonicalJson(bootstrapTrustRoot(readFileSync(file('root.json')), sha256(readFileSync(file('root.json')))).state));
    const result = await run('trust', 'draft', 'next', '--current', file('root.json'), '--state', file('state.json'), '--change', 'add-admin-delegation',
      '--admin-principal', 'joe', '--admin-delegation-ref', 'maintenance-extra', '--admin-resource', 'host:effect-key-registry', '--out', file('admin-next.json'), '--expires-at', expires);
    expect(result.response.exitCode, result.response.message).toBe(0);
    const next = parseDraft(readFileSync(file('admin-next.json')));
    expect(next.signed.delegations.slice(0, 2)).toEqual(draft.signed.delegations); expect(next.signed.policy).toEqual(draft.signed.policy);
  });
});
