// Closed schema-first readers; unknown versions preserve bytes and refuse before authority use.
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicKey } from 'node:crypto';
import { refuse } from './errors.mjs';
import { canonicalBytes } from './json.mjs';
import { emergencyRootCollision } from './schema-root-separation.mjs';
let ajv;
const id = 'https://aiwg.io/schemas/effects/HostKeyRegistry.v1.schema.json';
function compiled() {
  if (ajv) return ajv;
  let root = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    try { const p = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')); if (['aiwg', '@aiwg/cli'].includes(p.name)) break; } catch { /* ancestor */ }
    const next = dirname(root);
    if (next === root) refuse('REGISTRY_SCHEMA_UNAVAILABLE');
    root = next;
  }
  const next = new Ajv2020({ strict: true, allErrors: true });
  addFormats(next);
  next.addSchema(JSON.parse(readFileSync(join(root, 'schemas/security/aiwg-artifact-trust-root.v1.schema.json'), 'utf8')));
  next.addSchema(JSON.parse(readFileSync(join(root, 'schemas/effects/HostKeyRegistry.v1.schema.json'), 'utf8')));
  ajv = next;
  return ajv;
}
export function validateShape(definition, value) {
  const versions = { archivedApprovals: ['aiwg.host-archived-approvals.v1', 'UNSUPPORTED_ARCHIVE_APPROVAL_HISTORY_VERSION'], registry: ['aiwg.host-key-registry.v1', 'UNSUPPORTED_REGISTRY_VERSION'], journal: ['aiwg.host-key-transaction.v1', 'UNSUPPORTED_TRANSACTION_VERSION'] };
  if (versions[definition] && typeof value?.schemaVersion === 'string' && value.schemaVersion !== versions[definition][0]) refuse(versions[definition][1]);
  if (!compiled().getSchema(`${id}#/$defs/${definition}`)?.(value)) refuse('REGISTRY_SCHEMA_INVALID');
  return value;
}
const key = value => canonicalBytes(value).toString();
export const isCanonicalPath = path => isAbsolute(path) && resolve(path) === path;
export function validateRegistry(value) {
  validateShape('registry', value);
  const invalid = () => refuse('REGISTRY_SEMANTIC_INVALID');
  const maps = {};
  for (const name of ['tools', 'credentialInputs', 'providers', 'projects']) {
    maps[name] = new Map();
    for (const record of value[name]) { if (maps[name].has(record.id)) invalid(); maps[name].set(record.id, record); }
  }
  const kinds = { tool: 'tools', 'credential-input': 'credentialInputs', provider: 'providers', project: 'projects' };
  const retired = new Set();
  for (const tombstone of value.tombstones) {
    const id = `${tombstone.kind}/${tombstone.id}`;
    if (retired.has(id) || maps[kinds[tombstone.kind]].has(tombstone.id)) invalid();
    retired.add(id);
  }
  const guards = new Set(value.jevRefusals.map(key));
  const requireGuard = tuple => { if (!guards.has(key(tuple))) invalid(); };
  const origin = text => {
    let u; try { u = new URL(text); } catch { invalid(); }
    if (u.protocol !== 'https:' || u.origin !== text || u.username || u.password) invalid();
  };
  const segments = text => { if (text.split('/').some(x => x === '.' || x === '..' || !x)) invalid(); };
  for (const guard of value.jevRefusals) { origin(guard.origin); if (guard.kind === 'kv-path') segments(guard.path); }
  const reference = (map, ref) => { if (!maps[map].has(ref)) invalid(); return maps[map].get(ref); };
  for (const input of value.credentialInputs) if (input.kind === 'native') {
    reference('tools', input.toolRef);
    if (input.account !== `input/${input.id}`) invalid();
  } else if (!isCanonicalPath(input.path)) invalid();
  for (const provider of value.providers) {
    if (provider.kind === 'keychain' && provider.service === 'aiwg.openbao') invalid();
    try {
      const bytes = Buffer.from(provider.publicSpkiDer, 'base64');
      const publicKey = createPublicKey({ key: bytes, type: 'spki', format: 'der' });
      if (publicKey.asymmetricKeyType !== 'ed25519' || publicKey.export({ type: 'spki', format: 'der' }).toString('base64') !== provider.publicSpkiDer) invalid();
    } catch { invalid(); }
    for (const name of ['toolRef', 'moduleRef']) if (provider[name]) reference('tools', provider[name]);
    if (provider.origin) origin(provider.origin);
    if (provider.kind === 'bitwarden') {
      origin(provider.server);
      if (![provider.userId, provider.itemId].every(id => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))) invalid();
    }
    const sessionRef = provider.kind === 'bitwarden' ? provider.sessionInputRef : provider.kind === 'onepassword' && provider.session.mode === 'service-account' ? provider.session.inputRef : null;
    if (sessionRef && reference('credentialInputs', sessionRef).kind !== 'native') invalid();
    if (provider.path && provider.kind === 'vault-kv-v2') segments(provider.path);
    if (provider.auth?.method === 'approle') {
      for (const name of ['roleIdRef', 'secretIdRef']) if (reference('credentialInputs', provider.auth[name]).kind !== 'native') invalid();
      requireGuard({ kind: 'approle', origin: provider.origin, authMount: provider.auth.mount, role: provider.auth.role });
    } else if (provider.auth && reference('credentialInputs', provider.auth.inputRef).kind !== 'private-file') invalid();
    if (provider.kind === 'vault-kv-v2') requireGuard({ kind: 'kv-path', origin: provider.origin, mount: provider.mount, path: provider.path });
    for (const escrow of provider.escrowLocations) requireGuard({ kind: 'kv-path', ...escrow });
  }
  const contained = (path, parent) => path === parent || path.startsWith(`${parent}/`);
  for (const provider of value.providers) if (provider.path && isAbsolute(provider.path)) {
    if (!isCanonicalPath(provider.path)) invalid();
    for (const project of value.projects) for (const directory of [project.workspace, project.gitDir, project.artifactRoot].filter(Boolean)) {
      if (contained(provider.path, directory.path)) invalid();
    }
  }
  const approvals = value.projects.flatMap(project => [...project.approvals, ...project.retiredApprovals]);
  const approvalRefs = new Set(approvals.filter(approval => approval.mode === 'independent').map(approval => approval.providerRef));
  const routineRefs = new Set(value.projects.flatMap(project => Object.values(project.routine).map(binding => binding.providerRef)));
  const routineSpkis = new Set(value.providers.filter(provider => routineRefs.has(provider.id) || !approvalRefs.has(provider.id)).map(provider => provider.publicSpkiDer));
  for (const approval of approvals) if (approval.mode === 'legacy-bound') routineSpkis.add(approval.publicSpkiDer);
  const independent = approvals.filter(approval => approval.mode === 'independent');
  if (independent.some(approval => routineSpkis.has(approval.publicSpkiDer))) invalid();
  const emergencySpkis = new Set(independent.filter(approval => approval.tier === 'break-glass').map(approval => approval.publicSpkiDer));
  if (independent.some(approval => approval.tier !== 'break-glass' && emergencySpkis.has(approval.publicSpkiDer)) || emergencyRootCollision(value)) invalid();
  const workspaces = new Set();
  for (const project of value.projects) {
    if (project.acceptedStateDigest && !project.acceptedRoot) invalid();
    const { path: _path, ...physical } = project.workspace;
    const identity = key(physical);
    if (workspaces.has(identity)) invalid();
    workspaces.add(identity);
    const routine = Object.entries(project.routine);
    for (const [subsystem, binding] of routine) {
      if (reference('providers', binding.providerRef).kind === 'hardware') invalid();
      if (project.dormantSubsystems.includes(subsystem)) invalid();
    }
    const tuples = new Set();
    for (const approval of project.approvals) {
      const provider = reference('providers', approval.providerRef);
      if (provider.publicSpkiDer !== approval.publicSpkiDer) invalid();
      const tuple = `${approval.principal}/${approval.tier}`;
      if (tuples.has(tuple)) invalid(); tuples.add(tuple);
    }
    for (const archive of project.archivedTrust) if (project.acceptedRoot && project.acceptedRoot.version <= archive.highestRootVersion) invalid();
    const floors = new Set();
    // Floors are authority constraints: strict policy implies v3 grants and v2 proof/bundle formats.
    for (const floor of project.formatFloors) {
      if (floors.has(floor.subsystem)) invalid(); floors.add(floor.subsystem);
      if (project.approvalPolicy === 'strict-independent' && (floor.minimumGrantVersion < 3 || floor.minimumBundleVersion < 2 || floor.v3RecordVersion < 2)) invalid();
    }
    if (project.approvalPolicy === 'strict-independent' && Object.keys(project.routine).some(subsystem => !floors.has(subsystem))) invalid();
  }
  return value;
}
