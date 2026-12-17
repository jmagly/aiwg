// Isolated enrolled public metadata and byte snapshots for authoring CLI regressions.
import { createPublicKey, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { artifactVerifyHandler } from '../../../src/cli/handlers/artifact-verify.js';
import { bootstrapTrustRoot, canonicalJson, sha256, trustRootSigningBytes } from '../../../src/security/artifact-trust.js';
import { asRoot, parseDraft } from '../../../src/security/trust-authoring.js';
import { validateRegistry, validateShape } from '../../../src/effects/host-registry/schema.mjs';
import { directoryIdentity } from '../../../src/effects/host-registry/identity.mjs';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import { testKey } from '../../unit/effects/helpers.js';
import { p256Sign } from './authorization-trust-legacy.js';
import type { HostRegistry, HostOutput } from '../../../src/effects/host-registry/schema-types.js';

export const authoringExpiry = '2099-01-01T00:00:00Z';
export function authoringFixture(key = testKey('trust-root')) {
  const home = mkdtempSync(join(tmpdir(), 'trust-slice2a-'));
  const restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  const workspace = join(home, 'workspace'), staging = join(home, 'public');
  mkdirSync(join(workspace, '.aiwg/security'), { recursive: true, mode: 0o700 }); mkdirSync(staging, { mode: 0o700 });
  const security = join(home, '.config/aiwg/security'); mkdirSync(security, { recursive: true, mode: 0o700 });
  const registryFile = join(security, 'key-registry.json');
  const der = (privateKey: KeyObject) => createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  const registry: HostRegistry = { schemaVersion: 'aiwg.host-key-registry.v1', revision: 1, tools: [], credentialInputs: [], jevRefusals: [], tombstones: [],
    providers: [{ id: 'routine', kind: 'file', path: join(home, 'never-read-private-key'), encoding: 'legacy-auto', access: 'managed',
      publicSpkiDer: der(testKey('a')).toString('base64'), interaction: 'none', qualification: null, escrowLocations: [] }],
    projects: [{ id: 'fixture', workspace: directoryIdentity(workspace), gitDir: null, artifactRoot: directoryIdentity(join(workspace, '.aiwg')),
      tenant: 'local', project: 'effects-project', routine: { custom: { providerRef: 'routine' } }, approvals: [], retiredApprovals: [], acceptedRoot: null,
      approvalPolicy: 'legacy-bound', adminPolicy: 'terminal-or-grant', ceilingPreimages: [],
      formatFloors: [{ subsystem: 'custom', minimumGrantVersion: 1, minimumBundleVersion: 1, v3RecordVersion: 1 }],
      archivedTrust: [], dormantSubsystems: ['review', 'job', 'delivery'] }] };
  const file = (name: string) => join(staging, name);
  const save = () => { validateRegistry(registry); writeFileSync(registryFile, JSON.stringify(registry), { mode: 0o600 }); };
  save(); writeFileSync(file('root.pub'), der(key));
  writeFileSync(file('role.yaml'), readFileSync('agentic/code/frameworks/ops-complete/templates/roles/research.yaml', 'utf8') + '    allowed_paths: [docs]\n');
  const initArgs = (out = 'draft.json') => ['trust', 'draft', 'init', '--out', file(out), '--root-key', `offline=${file('root.pub')}`,
    '--custodian', 'offline=Joe', '--principal', 'operator', '--role-file', file('role.yaml'), '--agent', 'researcher',
    '--repo', 'example/repo', '--environment', 'local', '--expires-at', authoringExpiry];
  const text = (args: string[]) => artifactVerifyHandler.execute({ args, rawArgs: [], cwd: workspace, frameworkRoot: workspace });
  const run = async (args: string[]) => {
    const response = await text([...args, '--json']);
    const result: HostOutput = JSON.parse(response.message!); validateShape('output', result);
    return { response, result };
  };
  const init = async (extra: string[] = []) => {
    const { response } = await run([...initArgs(), ...extra]);
    if (response.exitCode) throw new Error(response.message);
    return parseDraft(readFileSync(file('draft.json')));
  };
  const attach = async (draftFile = file('draft.json'), out = file('root.json'), signer = key, identity = 'offline', base: string[] = []) => {
    const payload = trustRootSigningBytes(asRoot(parseDraft(readFileSync(draftFile))));
    const ec = signer.asymmetricKeyType === 'ec';
    writeFileSync(file('signature'), ec ? p256Sign(payload, signer) : sign(null, payload, signer));
    return run(['trust', 'attach-signature', '--draft', draftFile, '--out', out, '--identity-id', identity,
      '--signature-file', file('signature'), '--signature-encoding', ec ? 'p256-der' : 'ed25519-raw', '--payload-sha256', sha256(payload), ...base]);
  };
  const base = async () => {
    await init(); const { response } = await attach(); if (response.exitCode) throw new Error(response.message);
    const bytes = readFileSync(file('root.json')); writeFileSync(file('state.json'), canonicalJson(bootstrapTrustRoot(bytes, sha256(bytes)).state));
    return ['--current', file('root.json'), '--state', file('state.json')];
  };
  return { home, workspace, staging, security, registryFile, registry, key, file, save, text, run, initArgs, init, attach, base,
    cleanup: () => { restore(); rmSync(home, { recursive: true, force: true }); } };
}
export type AuthoringFixture = ReturnType<typeof authoringFixture>;
export function treeBytes(directory: string): Record<string, string> {
  const result: Record<string, string> = {};
  function visit(path: string) {
    const stat = lstatSync(path);
    if (stat.isDirectory()) { result[path] = `directory:${stat.mode & 0o777}`; for (const name of readdirSync(path).sort()) visit(join(path, name)); }
    else if (stat.isSymbolicLink()) result[path] = 'symlink';
    else result[path] = readFileSync(path).toString('base64');
  }
  visit(directory); return result;
}
