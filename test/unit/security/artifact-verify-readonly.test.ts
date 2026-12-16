import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, statSync, readdirSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { artifactVerifyHandler } from '../../../src/cli/handlers/artifact-verify.js';
import { bootstrapTrustRoot, canonicalJson, dssePae, sha256, trustRootSigningBytes, type ArtifactTrustRoot } from '../../../src/security/artifact-trust.js';
import { readArtifactResult } from '../../../src/security/artifact-result.js';
import { directoryIdentity } from '../../../src/effects/host-registry/identity.mjs';
import { runtime } from '../../../src/effects/host-registry/runtime.mjs';
import { validateRegistry } from '../../../src/effects/host-registry/schema.mjs';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import type { HostRegistry } from '../../../src/effects/host-registry/schema-types.js';

let home: string, cwd: string, registryPath: string, rootPath: string, statePath: string;
let restore: () => void, registry: HostRegistry, rootBytes: Buffer;
let attestation: object;
const key = generateKeyPairSync('ed25519'), release = generateKeyPairSync('ed25519');
const publicKey = (pair: typeof key) => pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const artifact = Buffer.from('synthetic public verification bytes');
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'verify-readonly-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg'));
  cwd = join(home, 'workspace'); mkdirSync(join(cwd, '.aiwg/security'), { recursive: true });
  rootPath = join(cwd, '.aiwg/security/artifact-trust-root.json'); statePath = join(cwd, '.aiwg/security/artifact-trust-state.json');
  mkdirSync(join(home, '.config/aiwg/security'), { recursive: true, mode: 0o700 }); registryPath = join(home, '.config/aiwg/security/key-registry.json');
  const now = new Date().toISOString(), expiry = '2099-01-01T00:00:00Z';
  const root: ArtifactTrustRoot = { mediaType: 'application/vnd.aiwg.artifact-trust-root.v1+json', signatures: [], signed: {
    schemaVersion: 'aiwg.artifact-trust-root.v1', version: 1, issuedAt: '2026-01-01T00:00:00Z', expiresAt: expiry,
    identities: [{ id: 'offline', kind: 'public-key', algorithm: 'ed25519', independenceGroup: 'joe', publicKey: publicKey(key) },
      { id: 'publisher', kind: 'public-key', algorithm: 'ed25519', independenceGroup: 'publisher', publicKey: publicKey(release) }],
    sigstoreProfiles: [], root: { keyIds: ['offline'], threshold: 1, scope: { assetTypes: ['documentation'], namespaces: ['example/repo'], channels: ['stable'] } },
    delegations: [{ id: 'publication', parent: 'root', keyIds: ['publisher'], threshold: 1, scope: { assetTypes: ['documentation'], namespaces: ['example/repo'], channels: ['stable'] } }],
    revocations: [], policy: { name: 'synthetic', requireMaterialDigests: false, maxFreezeSeconds: 86400, allowPolicyExempt: [] } } };
  root.signatures = [{ identityId: 'offline', sig: sign(null, trustRootSigningBytes(root), key.privateKey).toString('base64') }];
  rootBytes = Buffer.from(canonicalJson(root) + '\n');
  writeFileSync(rootPath, rootBytes, { mode: 0o600 });
  writeFileSync(statePath, JSON.stringify(bootstrapTrustRoot(rootBytes, sha256(rootBytes)).state), { mode: 0o600 });
  const payload = Buffer.from(canonicalJson({ _type: 'https://in-toto.io/Statement/v1',
    subject: [{ name: 'artifact.txt', digest: { sha256: sha256(artifact) } }], predicateType: 'https://aiwg.io/attestations/artifact-provenance/v1',
    predicate: { schemaVersion: 'aiwg.artifact-provenance.v1', assetType: 'documentation', publisher: { id: 'test', namespace: 'example/repo' },
      publication: { version: '1', channel: 'stable', sequence: 1 }, issuedAt: now, expiresAt: expiry } }));
  attestation = { mediaType: 'application/vnd.aiwg.artifact-attestation.v1+json', envelope: {
    payloadType: 'application/vnd.in-toto+json', payload: payload.toString('base64'),
    signatures: [{ keyid: 'publisher', sig: sign(null, dssePae('application/vnd.in-toto+json', payload), release.privateKey).toString('base64') }] },
    verificationMaterial: { kind: 'public-key', algorithm: 'ed25519', publicKey: publicKey(release) } };
  writeFileSync(join(cwd, 'artifact.txt'), artifact); writeFileSync(join(cwd, 'attestation.json'), JSON.stringify(attestation));
  registry = { schemaVersion: 'aiwg.host-key-registry.v1', revision: 1, providers: [], tools: [], credentialInputs: [], jevRefusals: [], tombstones: [],
    projects: [{ id: 'fixture', workspace: directoryIdentity(cwd), gitDir: null, artifactRoot: directoryIdentity(join(cwd, '.aiwg')),
      tenant: 'local', project: 'example/repo', routine: {}, approvals: [], retiredApprovals: [], acceptedRoot: { rootSha256: sha256(rootBytes), version: 1 },
      approvalPolicy: 'legacy-bound', adminPolicy: 'terminal-or-grant', ceilingPreimages: [], formatFloors: [], archivedTrust: [], dormantSubsystems: ['review', 'job', 'delivery', 'custom'] }] };
  save();
});
afterEach(() => { vi.unstubAllGlobals(); restore(); rmSync(home, { force: true, recursive: true }); });
function save() { validateRegistry(registry); writeFileSync(registryPath, JSON.stringify(registry), { mode: 0o600 }); }
function snapshot() {
  return [rootPath, statePath, registryPath].map(path => { const s = statSync(path); return [path, sha256(readFileSync(path)), s.mtimeMs, s.ctimeMs]; });
}
function directories() {
  return [join(cwd, '.aiwg/security'), join(home, '.config/aiwg/security')].map(path => {
    const st = statSync(path); return [path, readdirSync(path), st.mtimeMs, st.ctimeMs];
  });
}
async function verify(extra: string[] = []) {
  const args = ['artifact.txt', ...extra.includes('--attestation') ? [] : ['--attestation', 'attestation.json'],
    ...extra.includes('--policy') ? [] : ['--policy', rootPath], '--json', ...extra];
  return artifactVerifyHandler.execute({ args, rawArgs: [], cwd, frameworkRoot: cwd });
}
describe('N4 generic verify always reads only', () => {
  it.each([[], ['--offline'], ['--no-write-state'], ['--host-accepted'], ['--offline', '--no-write-state']])('checks enrolled live roots by default and writes nothing: %j', async flags => {
    const before = snapshot(), dirs = directories();
    const response = await verify(flags);
    expect(response.exitCode, response.message).toBe(0);
    const result = readArtifactResult(JSON.parse(response.message!));
    expect(result).toMatchObject({ schemaVersion: 'aiwg.verify.result.v2', verificationMode: 'host-accepted', localAuthority: false, independentCheck: false });
    expect(result).not.toHaveProperty('nextState');
    expect(snapshot()).toEqual(before); expect(directories()).toEqual(dirs);
  });
  it('refuses a paired attacker root/state when the enrolled accepted digest differs, before fetching', async () => {
    registry.projects[0].acceptedRoot!.rootSha256 = '0'.repeat(64); save();
    const fetch = vi.fn(() => { throw new Error('fetch must not run'); }); vi.stubGlobal('fetch', fetch);
    const before = snapshot(), dirs = directories();
    const response = await verify(['--attestation', 'https://fixture.invalid/attestation']);
    expect(response.exitCode).toBe(6);
    expect(JSON.parse(response.message!)).toMatchObject({ operation: 'verify', reason: 'HOST_ROOT_MISMATCH', independentCheck: false });
    expect(fetch).not.toHaveBeenCalled(); expect(snapshot()).toEqual(before); expect(directories()).toEqual(dirs);
  });
  it('refuses enrolled version mismatch without mutating state', async () => {
    registry.projects[0].acceptedRoot!.version = 2; save(); const before = snapshot();
    expect((await verify()).exitCode).toBe(6); expect(snapshot()).toEqual(before);
  });
  it('rechecks registry drift after asynchronous public input retrieval', async () => {
    const beforeState = readFileSync(statePath), beforeRoot = readFileSync(rootPath);
    vi.stubGlobal('fetch', vi.fn(async () => {
      registry.projects[0].acceptedRoot!.rootSha256 = '0'.repeat(64); save();
      const buffer = Buffer.from(JSON.stringify(attestation));
      return { ok: true, url: 'https://fixture.invalid/attestation', headers: new Headers(), arrayBuffer: async () => buffer };
    }));
    const response = await verify(['--attestation', 'https://fixture.invalid/attestation']);
    expect(response.exitCode).toBe(6); expect(readFileSync(statePath)).toEqual(beforeState); expect(readFileSync(rootPath)).toEqual(beforeRoot);
  });
  it('uses public mode for unenrolled live-named files and creates no registry', async () => {
    rmSync(join(home, '.config'), { recursive: true });
    const before = [readFileSync(rootPath), readFileSync(statePath)];
    const response = await verify(); expect(response.exitCode, response.message).toBe(0);
    expect(JSON.parse(response.message!)).toMatchObject({ verificationMode: 'public-read-only', localAuthority: false });
    expect([readFileSync(rootPath), readFileSync(statePath)]).toEqual(before);
    expect(readdirSync(home)).not.toContain('.config');
  });
  it('uses public mode for unregistered workspaces even when another project is enrolled', async () => {
    registry.projects = []; save(); const before = snapshot(), dirs = directories();
    const response = await verify(); expect(response.exitCode, response.message).toBe(0);
    expect(JSON.parse(response.message!).verificationMode).toBe('public-read-only');
    expect(snapshot()).toEqual(before); expect(directories()).toEqual(dirs);
  });
  it('N5 refuses malformed registry metadata when file identities cannot be classified', async () => {
    const publicRoot = join(cwd, 'public-root.json'), publicState = join(cwd, 'public-state.json');
    writeFileSync(publicRoot, rootBytes); writeFileSync(publicState, readFileSync(statePath)); writeFileSync(registryPath, '{');
    const before = snapshot();
    const response = await verify(['--policy', publicRoot, '--state', publicState]);
    expect(response.exitCode, response.message).not.toBe(0);
    expect(response.message).toContain('REGISTRY_JSON_INVALID'); expect(snapshot()).toEqual(before);
  });
  it('uses Windows public mode with live names and malformed registry, while explicit acceptance is unavailable', async () => {
    const platform = runtime.platform; runtime.platform = () => 'win32'; writeFileSync(registryPath, '{');
    const before = snapshot(), dirs = directories();
    try {
      const response = await verify(); expect(response.exitCode, response.message).toBe(0);
      expect(JSON.parse(response.message!).verificationMode).toBe('public-read-only');
      const explicit = await verify(['--host-accepted']); expect(explicit.exitCode).toBe(7);
      expect(JSON.parse(explicit.message!).reason).toBe('HOST_ACCEPTANCE_UNAVAILABLE');
      expect(snapshot()).toEqual(before); expect(directories()).toEqual(dirs);
    } finally { runtime.platform = platform; }
  });
  it('refuses pending host transactions without creating a reader lock', async () => {
    const lock = join(home, '.config/aiwg/security/key-registry.lock'); writeFileSync(lock, '', { mode: 0o600 });
    const before = snapshot(), dirs = directories();
    const response = await verify(); expect(response.exitCode).toBe(5);
    expect(JSON.parse(response.message!).reason).toBe('HOST_TRANSACTION_PENDING');
    expect(snapshot()).toEqual(before); expect(directories()).toEqual(dirs);
  });
  it('never creates state from an explicit public memory-bootstrap fingerprint, offline or online', async () => {
    const publicRoot = join(cwd, 'public-root.json'), publicState = join(cwd, 'absent-public-state.json');
    writeFileSync(publicRoot, rootBytes); const before = snapshot();
    for (const flags of [[], ['--offline']]) {
      const response = await verify(['--policy', publicRoot, '--state', publicState, '--root-fingerprint', sha256(rootBytes), '--no-write-state', ...flags]);
      expect(response.exitCode, response.message).toBe(0);
      expect(readdirSync(cwd)).not.toContain('absent-public-state.json');
    }
    expect(snapshot()).toEqual(before);
  });
  it('refuses live fingerprint bootstrap and leaves every trust file unchanged', async () => {
    const before = snapshot(), dirs = directories();
    const response = await verify(['--root-fingerprint', sha256(rootBytes), '--no-write-state']);
    expect(response.exitCode).toBe(27); expect(snapshot()).toEqual(before); expect(directories()).toEqual(dirs);
  });
  it('refuses memory bootstrap through a hardlinked live-state alias before fetching', async () => {
    const publicRoot = join(cwd, 'public-root.json'), alias = join(cwd, 'state-alias.json');
    writeFileSync(publicRoot, rootBytes); linkSync(statePath, alias);
    const fetch = vi.fn(() => { throw new Error('fetch must not run'); }); vi.stubGlobal('fetch', fetch);
    const before = snapshot();
    const response = await verify(['--policy', publicRoot, '--state', alias, '--root-fingerprint', sha256(rootBytes), '--no-write-state', '--attestation', 'https://fixture.invalid/attestation']);
    expect(response.exitCode).toBe(27); expect(fetch).not.toHaveBeenCalled(); expect(snapshot()).toEqual(before);
  });
  it('refuses incomplete legacy live bootstrap/update flags before any installation', async () => {
    const before = snapshot(), dirs = directories();
    for (const args of [['trust', 'bootstrap', '--root', rootPath, '--fingerprint', sha256(rootBytes)], ['trust', 'update', '--current', rootPath, '--next', rootPath]]) {
      const response = await artifactVerifyHandler.execute({ args, rawArgs: [], cwd, frameworkRoot: cwd });
      expect(response.exitCode).toBe(2);
      expect(response.message).toMatch(/expected-registry-digest|Unknown or ungrouped flag/);
    }
    expect(snapshot()).toEqual(before); expect(directories()).toEqual(dirs);
  });
});
