// Seed reviewed synthetic host metadata for installed integration tests without bypassing production selection.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
export async function enrollSyntheticInstalledSession(session, installed, keyPath = session.config.keyProvider?.path) {
  const load = name => import(pathToFileURL(join(installed, 'dist/src', name)).href);
  return enrollSyntheticSession(session, load, keyPath);
}
export async function enrollSyntheticSession(session, load, keyPath = session.config.keyProvider?.path, initialize = true) {
  const [{ accountPaths }, { projectIdentity }, { resolveProjectAiwgDir }, { LedgerSigningKey, parseLedgerPrivateKey }, { canonicalJson, sha256 }, { workspaceGitDir }] = await Promise.all([
    load('effects/host-registry/files.mjs'), load('effects/host-registry/identity.mjs'), load('config/project-artifacts-runtime.mjs'), load('effects/keys.js'), load('security/artifact-trust.js'), load('effects/host-registry/workspace-identity.mjs')]);
  const paths = accountPaths(); mkdirSync(paths.security, { recursive: true, mode: 0o700 });
  const registry = existsSync(paths.registry) ? JSON.parse(readFileSync(paths.registry, 'utf8')) : { schemaVersion: 'aiwg.host-key-registry.v1', revision: 0, tools: [], credentialInputs: [], providers: [], projects: [], jevRefusals: [], tombstones: [] };

  if (!keyPath?.endsWith('/synthetic-ledger-key')) throw new Error('Synthetic key fixture required');
  const key = new LedgerSigningKey(parseLedgerPrivateKey(readFileSync(keyPath, 'utf8')));
  for (const tombstone of registry.tombstones.filter(t => t.kind === 'project')) {
    const record = JSON.parse(readFileSync(join(paths.security, 'retired', `${tombstone.recordDigest.slice(7)}.json`), 'utf8'));
    if (record.workspace.path === session.projectDir) return;
  }
  const existing = registry.projects.find(p => p.workspace.path === session.projectDir);
  if (!existing) {
    const providerId = `fixture-${createHash('sha256').update(session.projectDir).digest('hex').slice(0, 16)}`;
    registry.providers.push({ id: providerId, kind: 'file', path: keyPath, publicSpkiDer: key.publicKey, encoding: 'legacy-auto', access: 'read-only', interaction: 'none', qualification: null, escrowLocations: [] });
    const identity = projectIdentity({ workspace: session.projectDir, gitDir: workspaceGitDir(session.projectDir), artifactRoot: resolveProjectAiwgDir(session.projectDir) });
    const project = { id: providerId, ...identity, tenant: session.scope.tenant, project: session.scope.project, routine: Object.fromEntries(['review', 'job', 'delivery', 'custom'].map(s => [s, { providerRef: providerId, ...(session.config.keyProvider ? { legacySelector: { kind: 'file', path: keyPath } } : {}) }])), approvals: [], retiredApprovals: [], acceptedRoot: null, acceptedStateDigest: null, approvalPolicy: 'legacy-bound', adminPolicy: 'terminal-or-grant', ceilingPreimages: [], formatFloors: [], archivedTrust: [], dormantSubsystems: [] };
    const rootFile = join(session.projectDir, '.aiwg/security/artifact-trust-root.json'), stateFile = join(session.projectDir, '.aiwg/security/artifact-trust-state.json');
    if (existsSync(rootFile) && existsSync(stateFile)) {
      const root = readFileSync(rootFile), state = readFileSync(stateFile);
      project.acceptedRoot = { rootSha256: sha256(root), version: JSON.parse(root).signed.version }; project.acceptedStateDigest = `sha256:${sha256(state)}`;
      // Match production legacy adoption: only the registered routine key's delegated tuples are accepted.
      const signed = JSON.parse(root).signed;
      project.approvals = signed.identities.flatMap(principal => principal.kind !== 'public-key'
        || principal.algorithm !== 'ed25519' || principal.publicKey !== key.publicKey ? []
        : ['standard', 'administrative', 'break-glass'].flatMap(tier => {
          const delegationIds = signed.delegations.filter(d => d.keyIds.includes(principal.id) && d.authorizationScope?.tiers.includes(tier)).map(d => d.id);
          return delegationIds.length ? [{ principal: principal.id, tier, providerRef: providerId, publicSpkiDer: key.publicKey, delegationIds, mode: 'legacy-bound' }] : [];
        }));
      for (const [directory, bytes] of [['roots', root], ['states', state]]) { mkdirSync(join(paths.security, directory), { mode: 0o700, recursive: true }); writeFileSync(join(paths.security, directory, `${sha256(bytes)}.json`), bytes, { mode: 0o600 }); }
    }
    registry.projects.push(project); registry.revision++;
    writeFileSync(paths.registry, canonicalJson(registry) + '\n', { mode: 0o600 });
  }
  if (!initialize) return;
  const [{ createGenesisKeyring }, { projectAiwgPath }] = await Promise.all([load('effects/keyring.js'), load('config/project-artifacts.js')]);
  for (const subsystem of ['review', 'job', 'delivery', 'custom']) {
    const file = projectAiwgPath(session.projectDir, 'effects', subsystem, 'keyring.json');
    if (existsSync(file)) continue;
    mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify(createGenesisKeyring({ ...session.scope, subsystem }, key, new Date().toISOString())), { mode: 0o600 });
  }
}
