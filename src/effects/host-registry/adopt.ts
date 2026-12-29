import { escapePublicText } from '../../security/trust-authoring-report.js';
import { delegationReapprovals } from '../../security/trust-delegation-review.js';
import { adoptionNext, unchangedAdoptionApprovals, adoptionApprovalMessage } from './adoption-next.js';
import { nativeTool } from './native-tool.js';
import { runtime } from './runtime.mjs';
import { readExistingNativeKey } from '../registered-native.js';
import { archivedHistory, stageArchiveHistory, snapshotArchiveHistory } from './archive-history.js';
import { manualPolicyRepair } from './remediation.js';
import { immutableSnapshot } from './immutable-snapshot.js';
import { validLegacyRoot } from './legacy-root.js';
import { parsePublicTrustRoot, publicIdentity } from '../../security/trust-authoring.js';
import { bootstrapCurrentTrustRoot } from './current-root.js';
// Atomic all-subsystem migration preserves public rings, ledger bytes and existing eligible approvals.
import { join, resolve, isAbsolute } from 'node:path';
import { realpathSync, lstatSync, readdirSync } from 'node:fs';
import { getConfigPath } from '../../config/control-config-path.js';
import { projectAiwgPath, projectControlPath, resolveProjectAiwgDir } from '../../config/project-artifacts.js';
import { parseTrustRoot, publicKeyFingerprint, sha256, canonicalJson, type ArtifactTrustRoot } from '../../security/artifact-trust.js';
import { parsePublicJson } from '../../security/trust-public-io.js';
import { effectSession } from '../host.js';
import { LedgerSigningKey, parseLedgerPrivateKey } from '../keys.js';
import { projectIdentity, sameDirectoryIdentity, sameFilesystemIdentity } from './identity.mjs';
import { signingPreflight, adoptionPlanningPreflight } from './environment.mjs';
import { accountPaths, checkedFile } from './files.mjs';
import { readJevRegistry } from './store.mjs';
import { validateRegistry } from './schema.mjs';
import { assertCredentialKeySeparation } from './credential-key-separation.js';
import { required, absolute, onlyFlags, SUBSYSTEMS, type RegistryArgs } from './arguments.js';
import { optionalPublic, publicRing, legacySelector, byteDigest } from './inventory.js';
import { emptyRegistry, newPlan, objectDigest, sealOperation, type PreparedOperation, type MutationFile } from './operation.js';
import { terminalConfirm, type RegistryInteraction } from './terminal.js';
import { policyLayers, administrativeReadiness } from './administrative.js';
import { applyAdoptionAppendix, assertFinalRenewalDates } from './adoption-appendix.js';
import { captureArchivedApprovals } from './archive-approvals.js';
import { repairedState, parsePublicTrustState } from './trust-state.js';
import type { HostProvider, HostProject, HostLegacySelector, HostArchiveHistory, HostReapproval } from './schema-types.js';
export interface AdoptionInteraction extends RegistryInteraction {
  /** Existing source-owner adapter; production never receives it from argv or project data. */
  loadSource?: (selector: HostLegacySelector) => Promise<LedgerSigningKey>;
}
const equal = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
const sourceDigest = (bytes: Buffer | null) => bytes ? byteDigest(bytes) : 'absent';
const legacyRootExpired = 'HOST_ROOT_EXPIRED: The never-adopted legacy root has expired; use archive-invalid for key-only adoption with retained history.';
function archiveHistory(roots: Buffer[], states: Buffer[], at: string): HostArchiveHistory {
  const history: HostArchiveHistory = { parsed: true, highestRootVersion: 0, revocations: [], identities: [], delegationIds: [], approvalCutoff: null, blockedSpkis: [] };
  if (!roots.length) { history.parsed = false; history.approvalCutoff = at; }
  for (const bytes of roots) {
    let root: ArtifactTrustRoot;
    try { parsePublicJson(bytes); root = parseTrustRoot(bytes); }
    catch { history.parsed = false; history.approvalCutoff = at; continue; }
    history.highestRootVersion = Math.max(history.highestRootVersion, root.signed.version);
    for (const identity of root.signed.identities) {
      const spkiSha256 = identity.kind === 'public-key' ? `sha256:${publicKeyFingerprint(identity.publicKey)}` : null;
      const row = { identityId: identity.id, spkiSha256, identityDigest: objectDigest(identity) };
      if (history.identities.some(i => i.identityId === row.identityId && !equal(i, row))) throw new Error('ARCHIVE_IDENTITY_CONFLICT');
      if (!history.identities.some(i => equal(i, row))) history.identities.push(row);
    }
    for (const revocation of root.signed.revocations) {
      if (!history.revocations.some(row => equal(row, revocation))) history.revocations.push(revocation);
      const identity = history.identities.find(i => i.identityId === revocation.identityId);
      for (const key of [revocation.keyId, identity?.spkiSha256]) if (key && !history.blockedSpkis.includes(key)) history.blockedSpkis.push(key);
    }
    for (const delegation of root.signed.delegations) if (!history.delegationIds.includes(delegation.id)) history.delegationIds.push(delegation.id);
  }
  for (const bytes of states) {
    let state;
    try { state = parsePublicTrustState(bytes); } catch { continue; }
    if (Date.parse(state.trustedTime) > Date.parse(at) || Object.values(state.channels).some(channel => Date.parse(channel.verifiedAt) > Date.parse(at))) throw new Error('TRUSTED_TIME_ROLLBACK');
    const matching = roots.find(root => sha256(root) === state.rootSha256);
    if (matching) try {
      const root = parseTrustRoot(matching);
      const verified = bootstrapCurrentTrustRoot(matching, state.rootSha256, 'candidate', root.signed.issuedAt);
      if (verified.root.signed.version === state.rootVersion) history.highestRootVersion = Math.max(history.highestRootVersion, state.rootVersion);
    } catch { /* An unverified state cannot raise a root floor (binding amendment). */ }
  }
  return history;
}
export async function prepareAdoption(args: RegistryArgs): Promise<PreparedOperation> {
  onlyFlags(args, ['workspace', 'tenant', 'project', 'expected-config-digest', 'expected-registry-digest', 'trust', 'trust-root', 'trust-state', 'expected-root-sha256',
    'next-root', 'expected-next-root-sha256', 'expected-root-version', 'expected-root-file-digest', 'expected-state-file-digest', 'archive-reason', 'interactive', 'repair-state', 'prepare-admin-plan']);
  if (args.flags.has('dry-run')) adoptionPlanningPreflight(); else signingPreflight();
  const workspace = realpathSync(absolute(args, 'workspace'));
  const hostSecurity = accountPaths().security;
  if (hostSecurity === workspace || hostSecurity.startsWith(`${workspace}/`) || workspace.startsWith(`${hostSecurity}/`)) throw new Error('WORKSPACE_OVERLAPS_HOST_AUTHORITY');
  const configPath = getConfigPath(workspace), configBytes = optionalPublic(configPath);
  if (required(args, 'expected-config-digest') !== byteDigest(configBytes ?? Buffer.alloc(0))) throw new Error('CONFIG_PREIMAGE_CONFLICT');
  const view = await readJevRegistry();
  if (required(args, 'expected-registry-digest') !== (view?.digest ?? 'absent')) throw new Error('REGISTRY_CAS_CONFLICT');
  if (view?.registry.projects.some(p => p.workspace.path === workspace)) throw new Error('ALREADY_ENROLLED: use ordinary gated enroll/rebind');
  const registry = structuredClone(view?.registry ?? emptyRegistry()); registry.revision++;
  const tenant = required(args, 'tenant'), projectName = required(args, 'project');
  const base = await effectSession(workspace, 'custom');
  if (view?.registry.projects.some(p => p.tenant === base.scope.tenant && p.project === base.scope.project)) throw new Error('HOST_PROJECT_REBIND_REQUIRED: an enrolled scope cannot move through adopt');
  if (base.scope.tenant !== tenant || base.scope.project !== projectName) throw new Error('CONFIG_SCOPE_CONFLICT');
  if (args.groups.length !== 4 || args.groups.some((g, index) => g.subsystem !== SUBSYSTEMS[index])) throw new Error('ADOPT_REQUIRES_ALL_FOUR_SUBSYSTEMS_IN_ORDER');
  let gitDir: string | null = null;
  try {
    const dotgit = join(workspace, '.git');
    const stat = lstatSync(dotgit);
    if (stat.isSymbolicLink()) throw new Error('GIT_DIRECTORY_SYMLINK');
    if (stat.isDirectory()) gitDir = dotgit;
    else {
      const match = /^gitdir: ([^\r\n]+)\n?$/.exec(optionalPublic(dotgit)?.toString('utf8') ?? '');
      if (!match) throw new Error('GIT_DIRECTORY_INVALID');
      gitDir = resolve(workspace, match[1]);
    }
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const identity = projectIdentity({ workspace, gitDir, artifactRoot: resolveProjectAiwgDir(workspace) });
  if (registry.projects.some(p => sameFilesystemIdentity(p.workspace, identity.workspace))) throw new Error('HOST_PROJECT_REBIND_REQUIRED: filesystem identity already enrolled');
  for (const tombstone of registry.tombstones.filter(t => t.kind === 'project')) {
    const bytes = checkedFile(join(accountPaths().security, 'retired', `${tombstone.recordDigest.slice(7)}.json`), accountPaths().account.uid);
    const record = parsePublicJson(bytes) as HostProject;
    if (objectDigest(record) !== tombstone.recordDigest) throw new Error('HOST_RETIRED_RECORD_INVALID');
    if (record.workspace.path === workspace || sameFilesystemIdentity(record.workspace, identity.workspace)) throw new Error('PROJECT_RETIRED: use old-authority gated reactivation');
  }
  const { path: _path, ...filesystemIdentity } = identity.workspace;
  const id = `project-${objectDigest(filesystemIdentity).slice(7, 62)}`;
  if (registry.tombstones.some(t => t.kind === 'project' && t.id === id)) throw new Error('PROJECT_RETIRED: use old-authority gated reactivation');
  const project: HostProject = { id, ...identity, tenant, project: projectName, routine: {}, approvals: [], retiredApprovals: [], acceptedRoot: null,
    acceptedStateDigest: null, approvalPolicy: 'legacy-bound', adminPolicy: 'terminal-or-grant', ceilingPreimages: [], formatFloors: [], archivedTrust: [], dormantSubsystems: [] };
  const files: MutationFile[] = [], captured = new Map<string, Buffer | null>();
  const capture = (path: string) => { const bytes = optionalPublic(path); captured.set(path, bytes); return bytes; };
  captured.set(configPath, configBytes);
  let root: ArtifactTrustRoot | undefined;
  let acceptedRootBytes: Buffer | undefined;
  let approvalRoot: ArtifactTrustRoot | undefined;
  let reapprovalRequired: HostReapproval[] = [];
  let nextRecheck: (() => void) | undefined;
  let archiveRecheck: (() => Promise<void>) | undefined;
  const trust = required(args, 'trust');
  if (args.flags.has('next-root') && trust !== 'existing') throw new Error('ADOPT_NEXT_REQUIRES_EXISTING');
  const liveRoot = projectControlPath(workspace, 'security/artifact-trust-root.json'), liveState = projectControlPath(workspace, 'security/artifact-trust-state.json');
  const rootPaths = [...new Set([liveRoot, projectAiwgPath(workspace, 'security/artifact-trust-root.json')])];
  const statePaths = [...new Set([liveState, projectAiwgPath(workspace, 'security/artifact-trust-state.json')])];
  if (trust !== 'none') {
    rootPaths.push(absolute(args, 'trust-root')); statePaths.push(absolute(args, 'trust-state'));
  }
  const roots = [...new Set(rootPaths)].map(path => ({ path, bytes: capture(path) }));
  const states = [...new Set(statePaths)].map(path => ({ path, bytes: capture(path) }));
  if (trust === 'none') {
    for (const directory of new Set([projectControlPath(workspace, 'security/trust-archive'), projectAiwgPath(workspace, 'security/trust-archive')])) {
      try { if (readdirSync(directory).length) throw new Error('TRUST_NONE_RETAINED_HISTORY'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    if (roots.some(r => r.bytes) || states.some(s => s.bytes)) throw new Error('TRUST_NONE_REQUIRES_POSITIVE_ABSENCE');
    if (['trust-root', 'trust-state', 'repair-state', 'expected-root-sha256', 'expected-root-version'].some(f => args.flags.has(f))) throw new Error('TRUST_NONE_HAS_NO_PAIR_FLAGS');
  } else if (trust === 'existing') {
    const sourceRoot = captured.get(absolute(args, 'trust-root'))!, sourceState = captured.get(absolute(args, 'trust-state'))!;
    if (!sourceRoot || roots.some(r => r.bytes && !r.bytes.equals(sourceRoot))) throw new Error('CONFLICTING_DISCOVERED_ROOTS');
    const next = args.flags.has('next-root');
    if (next && !captured.get(liveRoot)?.equals(sourceRoot)) throw new Error('ADOPT_NEXT_PREDECESSOR_MISMATCH');
    root = next ? parseTrustRoot(sourceRoot) : parsePublicTrustRoot(sourceRoot);
    if (Date.now() >= Date.parse(root.signed.expiresAt)) throw new Error(legacyRootExpired);
    const boot = bootstrapCurrentTrustRoot(sourceRoot, required(args, 'expected-root-sha256'), 'initial');
    if (String(root.signed.version) !== required(args, 'expected-root-version')) throw new Error('ROOT_VERSION_CONFLICT');
    let stateBytes = sourceState;
    if (args.flags.has('repair-state')) {
      if (required(args, 'expected-state-file-digest') !== sourceDigest(sourceState)) throw new Error('STATE_PREIMAGE_CONFLICT');
      stateBytes = Buffer.from(canonicalJson(repairedState(sourceRoot, states.flatMap(s => s.bytes ? [s.bytes] : []), 'initial')) + '\n');
    } else {
      if (!sourceState || states.some(s => s.bytes && !s.bytes.equals(sourceState))) throw new Error('STATE_REPAIR_REQUIRED');
      parsePublicJson(sourceState);
      const state = parsePublicTrustState(sourceState);
      if (state.rootSha256 !== boot.rootSha256 || state.rootVersion !== root.signed.version || Date.parse(state.trustedTime) > Date.now()) throw new Error('STATE_REPAIR_REQUIRED');
    }
    acceptedRootBytes = sourceRoot; approvalRoot = root;
    if (next) {
      const nextPath = absolute(args, 'next-root'), pin = required(args, 'expected-next-root-sha256');
      const candidate = capture(nextPath);
      if (!candidate) throw new Error('TRUST_CANDIDATE_MISSING');
      if (sha256(candidate) !== pin) throw new Error('ROOT_FINGERPRINT_MISMATCH');
      const previousState = stateBytes!;
      const checked = adoptionNext(sourceRoot, previousState, candidate);
      approvalRoot = unchangedAdoptionApprovals(root, checked.root);
      reapprovalRequired = delegationReapprovals(root, checked.root);
      root = checked.root; stateBytes = checked.state; acceptedRootBytes = candidate;
      nextRecheck = () => {
        const current = optionalPublic(nextPath);
        if (!current || sha256(current) !== pin) throw new Error('ROOT_FINGERPRINT_MISMATCH');
        adoptionNext(sourceRoot, previousState, current);
      };
      // Retain the exact old pair as well as the accepted pair, as repin does.
      for (const [bytes, kind] of [[sourceRoot, 'roots'], ...states.flatMap(s => s.bytes ? [[s.bytes, 'states'] as const] : [])] as const) {
        const path = join(accountPaths().security, kind, `${sha256(bytes)}.json`);
        if (!files.some(file => file.path === path)) files.push(immutableSnapshot(path, bytes));
      }
    }
    project.acceptedRoot = { rootSha256: sha256(acceptedRootBytes), version: root.signed.version };
    project.acceptedStateDigest = byteDigest(stateBytes!);
    for (const [path, bytes] of [[liveRoot, acceptedRootBytes], [liveState, stateBytes!]] as const) {
      files.push({ path, before: captured.get(path) ?? null, after: bytes });
      files.push(immutableSnapshot(join(accountPaths().security, path === liveRoot ? 'roots' : 'states', `${sha256(bytes)}.json`), bytes));
    }
  } else if (trust === 'archive-invalid') {
    const selectedRoot = captured.get(absolute(args, 'trust-root'))!, selectedState = captured.get(absolute(args, 'trust-state'))!;
    if (sourceDigest(selectedRoot) !== required(args, 'expected-root-file-digest') || sourceDigest(selectedState) !== required(args, 'expected-state-file-digest')) throw new Error('ARCHIVE_PREIMAGE_CONFLICT');
    if (!roots.some(r => r.bytes) && !states.some(s => s.bytes)) throw new Error('ARCHIVE_REQUIRES_PRESENT_INPUT');
    for (const entry of roots) if (entry.bytes) {
      if (validLegacyRoot(entry.bytes)) {
        throw new Error('VALID_ROOT_REQUIRES_STATE_ONLY_REPAIR');
      }
    }
    const unique = roots.filter(r => r.bytes);
    if (unique.some(r => !r.bytes!.equals(unique[0].bytes!))) throw new Error('CONFLICTING_DISCOVERED_ROOTS');
    const history = archiveHistory(unique.flatMap(r => r.bytes ? [r.bytes] : []), states.flatMap(s => s.bytes ? [s.bytes] : []), new Date().toISOString());
    const archive = { archiveId: 'pending', rootDigest: selectedRoot ? byteDigest(selectedRoot) : null, stateDigest: selectedState ? byteDigest(selectedState) : null,
      reason: required(args, 'archive-reason'), historyDigest: '', highestRootVersion: history.highestRootVersion };
    stageArchiveHistory(archive, history); project.archivedTrust.push(archive);
  } else throw new Error('Expected --trust existing|none|archive-invalid');
  const groups = new Map<string, string>();
  for (const group of args.groups) {
    const session = await effectSession(workspace, group.subsystem), ring = publicRing(session);
    const flags = group.flags;
    if (flags.has('dormant')) {
      if (flags.size !== 1 || ring) throw new Error(`INVALID_DORMANT_SUBSYSTEM: ${group.subsystem}`);
      project.dormantSubsystems.push(group.subsystem); continue;
    }
    const providerId = flags.get('id'), kind = flags.get('kind');
    if (typeof providerId !== 'string' || groups.has(providerId) || !['file', 'keychain'].includes(String(kind))) throw new Error('INVALID_ADOPT_PROVIDER_GROUP');
    groups.set(providerId, group.subsystem);
    const assertions = ['expected-keyid', 'public-key-file', 'confirm-loaded-key'].filter(f => flags.has(f));
    if (assertions.length !== 1) throw new Error('Supply exactly one group identity assertion');
    const selector = legacySelector(session);
    const declared = kind === 'file' ? { kind, path: flags.get('path') } : { kind, service: flags.get('service'), account: flags.get('account') };
    if (!equal(selector, declared)) throw new Error(`LEGACY_SELECTOR_MISMATCH: ${group.subsystem}`);
    const allowed = ['id', 'kind', ...assertions, ...(kind === 'file' ? ['path'] : ['service', 'account'])];
    if ([...flags.keys()].some(f => !allowed.includes(f))) throw new Error('Mixed provider group fields');
    let publicSpkiDer = ring?.key.publicKey;
    if (flags.has('public-key-file')) {
      const publicPath = String(flags.get('public-key-file'));
      if (!isAbsolute(publicPath) || resolve(publicPath) !== publicPath) throw new Error('PUBLIC_KEY_FILE_REQUIRES_CANONICAL_ABSOLUTE_PATH');
      const bytes = capture(publicPath);
      if (!bytes) throw new Error('PUBLIC_KEY_FILE_MISSING');
      const publicKey = publicIdentity('reviewed-key', 'operator', bytes);
      if (publicKey.algorithm !== 'ed25519') throw new Error('ADOPT_REQUIRES_ED25519');
      const spki = publicKey.publicKey;
      if (publicSpkiDer && publicSpkiDer !== spki) throw new Error('PUBLIC_RING_KEY_MISMATCH'); publicSpkiDer = spki;
    }
    if (flags.has('expected-keyid') && (!publicSpkiDer || `sha256:${publicKeyFingerprint(publicSpkiDer)}` !== flags.get('expected-keyid'))) throw new Error('PUBLIC_RING_KEY_MISMATCH');
    // No-ring key is deliberately unresolved during dry-run; execution fills it only after foreground plan consent.
    const provider = { id: providerId, kind, publicSpkiDer: publicSpkiDer ?? '', interaction: 'none', qualification: null, escrowLocations: [], encoding: 'legacy-auto', access: 'read-only',
      ...(selector.kind === 'file' ? { path: selector.path } : { service: selector.service, account: selector.account, toolRef: 'legacy-native' }) } as HostProvider;
    if (provider.kind === 'keychain') {
      const tool = nativeTool();
      provider.toolRef = tool.id;
      if (runtime.platform() === 'darwin') provider.keychainPath = accountPaths().context.platformPaths.keychain;
      const existing = registry.tools.find(t => t.id === tool.id);
      if (existing && !equal(existing, tool)) throw new Error('NATIVE_TOOL_REPIN_REQUIRED');
      if (!existing) registry.tools.push(tool);
    }
    if (registry.providers.some(p => p.id === providerId)) throw new Error('PROVIDER_ID_ALREADY_REGISTERED');
    assertCredentialKeySeparation(registry, provider);
    registry.providers.push(provider); project.routine[group.subsystem] = { providerRef: providerId, legacySelector: selector };
    project.formatFloors.push({ subsystem: group.subsystem, minimumGrantVersion: 1, minimumBundleVersion: 1, v3RecordVersion: 1 });
    if (ring) captured.set(projectAiwgPath(workspace, 'effects', group.subsystem, 'keyring.json'), ring.bytes);
  }
  if (!Object.keys(project.routine).length) throw new Error('ADOPT_REQUIRES_ACTIVE_SUBSYSTEM');
  const oldLayers = await policyLayers(workspace);
  const renewal = args.flags.has('prepare-admin-plan') ? applyAdoptionAppendix(absolute(args, 'prepare-admin-plan'), workspace, byteDigest(configBytes ?? Buffer.alloc(0)), oldLayers, registry, captured, files) : null;
  const layers = renewal?.layers ?? oldLayers;
  const configured = layers.some(l => l.policy?.tiers?.administrative || l.policy?.tiers?.['break-glass']);
  if (configured) {
    project.adminPolicy = 'grant-required';
    for (const layer of layers) {
      const root = layer.source.slice(0, -'/.aiwg/aiwg.config'.length);
      const copy = projectAiwgPath(root, 'aiwg.config');
      for (const path of [...new Set([layer.source, ...(copy !== layer.source && optionalPublic(copy) ? [copy] : [])])]) {
        const bytes = capture(path); if (!bytes) throw new Error('POLICY_SOURCE_MISSING');
        const config = parsePublicJson(bytes) as { authorization?: { hitl?: unknown } };
        const oldPolicy = oldLayers.find(old => old.source === layer.source)?.policy;
        if (objectDigest(config.authorization?.hitl ?? null) !== objectDigest(oldPolicy ?? null)) throw new Error('POLICY_COPY_DIFFERS');
        const candidate = files.find(file => file.path === path)?.after ?? bytes;
        const digest = byteDigest(candidate);
        project.ceilingPreimages.push({ sourceId: `policy-${byteDigest(Buffer.from(path)).slice(7, 63)}`, sourcePath: path, digest });
        const snapshotPath = join(accountPaths().security, 'policies', `${digest.slice(7)}.json`);
        if (!files.some(file => file.path === snapshotPath)) files.push(immutableSnapshot(snapshotPath, candidate));
      }
    }
  }
  registry.projects.push(project);
  const plan = newPlan('adopt', project, view, registry, byteDigest(configBytes ?? Buffer.alloc(0)));
  plan.reapprovalRequired = reapprovalRequired;
  if (renewal) plan.renewal = renewal.appendix.renewal;
  if (trust === 'archive-invalid') {
    const archive = project.archivedTrust[0]; archive.archiveId = `tx-${plan.attemptId}`;
    if (!archivedHistory(archive).parsed) {
      archivedHistory(archive).approvalCutoff = plan.createdAt;
      for (const provider of registry.providers) if (provider.publicSpkiDer) {
        const keyId = `sha256:${publicKeyFingerprint(provider.publicSpkiDer)}`;
        if (!archivedHistory(archive).blockedSpkis.includes(keyId)) archivedHistory(archive).blockedSpkis.push(keyId);
      }
    }
    archiveRecheck = await captureArchivedApprovals(project, plan, files, captured);
    archive.discoveredFiles = [];
    for (const [entries, filename] of [[roots, 'artifact-trust-root.json'], [states, 'artifact-trust-state.json']] as const) {
      const selectedPath = absolute(args, filename.includes('-root') ? 'trust-root' : 'trust-state');
      const original = entries.find(entry => entry.path === selectedPath && entry.bytes);
      if (original) files.push({ path: projectControlPath(workspace, 'security/trust-archive', archive.archiveId, filename), before: null, after: original.bytes });
      for (const entry of entries) if (entry.bytes) {
        const archiveName = `${sha256(entry.bytes)}-${filename}`;
        archive.discoveredFiles.push({ sourcePath: entry.path, digest: byteDigest(entry.bytes), archiveName });
        const destination = projectControlPath(workspace, 'security/trust-archive', archive.archiveId, archiveName);
        if (!files.some(file => file.path === destination)) files.push({ path: destination, before: null, after: entry.bytes });
        if ([liveRoot, liveState, projectAiwgPath(workspace, 'security/artifact-trust-root.json'), projectAiwgPath(workspace, 'security/artifact-trust-state.json')].includes(entry.path)) files.push({ path: entry.path, before: entry.bytes, after: null });
      }
    }
  }
  function bindApprovals() {
    for (const archive of project.archivedTrust) snapshotArchiveHistory(archive, files);
    project.approvals = [];
    const custom = registry.providers.find(p => p.id === project.routine.custom?.providerRef);
    if (approvalRoot && custom?.publicSpkiDer) for (const principal of approvalRoot.signed.identities) if (principal.kind === 'public-key'
      && principal.algorithm === 'ed25519' && publicKeyFingerprint(principal.publicKey) === publicKeyFingerprint(custom.publicSpkiDer)) {
      for (const tier of ['standard', 'administrative', 'break-glass'] as const) {
        const delegationIds = approvalRoot.signed.delegations.filter(d => d.keyIds.includes(principal.id) && d.authorizationScope?.tiers.includes(tier)).map(d => d.id);
        if (delegationIds.length) project.approvals.push({ principal: principal.id, tier, providerRef: custom.id, publicSpkiDer: custom.publicSpkiDer, delegationIds, mode: 'legacy-bound' });
      }
    }
    plan.registryAfter = byteDigest(Buffer.from(canonicalJson(registry) + '\n'));
    plan.affectedProjects[0].afterRecordDigest = objectDigest(project);
  }
  bindApprovals();
  plan.inputPreimages = [...captured].map(([path, bytes]) => ({ path, digest: bytes ? byteDigest(bytes) : null }));
  plan.policyPreimages = project.ceilingPreimages;
  const prepared: PreparedOperation = { registry, plan, files, project, view, recheck: async () => {
    for (const provider of registry.providers.filter(p => !view?.registry.providers.some(old => old.id === p.id))) assertCredentialKeySeparation(registry, provider);
    const currentIdentity = projectIdentity({ workspace, gitDir, artifactRoot: resolveProjectAiwgDir(workspace) });
    if (!sameDirectoryIdentity(identity.workspace, currentIdentity.workspace) || !sameDirectoryIdentity(identity.artifactRoot, currentIdentity.artifactRoot)
      || identity.gitDir && (!currentIdentity.gitDir || !sameDirectoryIdentity(identity.gitDir, currentIdentity.gitDir))) throw new Error('WORKSPACE_IDENTITY_CHANGED');
    for (const [path, bytes] of captured) if (path !== args.flags.get('next-root') && sourceDigest(optionalPublic(path)) !== sourceDigest(bytes)) throw new Error(`ADOPT_PREIMAGE_CHANGED: ${path}`);
    bindApprovals();
    await archiveRecheck?.();
    if (renewal) assertFinalRenewalDates(renewal.appendix);
    if (objectDigest(await policyLayers(workspace)) !== objectDigest(oldLayers)) throw new Error('ADOPT_POLICY_TOPOLOGY_CHANGED');
    nextRecheck?.();
    if (root) {
      const next = args.flags.has('next-root'), now = new Date().toISOString();
      if (!next && Date.parse(now) >= Date.parse(root.signed.expiresAt)) throw new Error(legacyRootExpired);
      bootstrapCurrentTrustRoot(acceptedRootBytes!, project.acceptedRoot!.rootSha256, next ? 'candidate' : 'initial', now);
    }
    if (configured && root) {
      const paths = await administrativeReadiness(workspace, root, project, registry, layers);
      if (paths.some(path => !path.usable)) throw new Error(`ADMINISTRATIVE_PATH_UNUSABLE: ${JSON.stringify(paths)}\n${manualPolicyRepair(layers)}`);
    } else if (configured && trust !== 'archive-invalid') throw new Error('NO_ROOT_FOR_ADMINISTRATIVE_CEILING');
  } };
  sealOperation(prepared);
  await prepared.recheck();
  return prepared;
}
export async function confirmAdoptionKeys(prepared: PreparedOperation, args: RegistryArgs, interaction: AdoptionInteraction = {}): Promise<void> {
  signingPreflight();
  await terminalConfirm(escapePublicText(JSON.stringify({ plan: prepared.plan, project: prepared.project, providers: prepared.registry.providers,
    message: prepared.project.archivedTrust.length ? 'Existing trust was already invalid. Only routine signing is enabled; new trust and roles require explicit setup.' : adoptionApprovalMessage(prepared.plan.reapprovalRequired), independentCheck: false }, null, 2)), objectDigest(prepared.plan), interaction);
  const loaded = new Map<string, LedgerSigningKey>();
  const confirmed = new Set<string>();
  for (const group of args.groups) {
    const binding = prepared.project.routine[group.subsystem]; if (!binding) continue;
    const provider = prepared.registry.providers.find(p => p.id === binding.providerRef)!;
    const selector = binding.legacySelector!;
    const locator = canonicalJson(selector);
    let key = loaded.get(locator);
    if (!key) {
      if (interaction.loadSource) key = await interaction.loadSource(selector);
      else if (selector.kind === 'file') key = new LedgerSigningKey(parseLedgerPrivateKey(checkedFile(selector.path, accountPaths().account.uid, 16384).toString('utf8')));
      else {
        if (provider.kind !== 'keychain') throw new Error('ADOPT_NATIVE_PROVIDER_REQUIRED');
        key = await readExistingNativeKey(provider, prepared.registry.tools.find(t => t.id === provider.toolRef)!);
      }
      loaded.set(locator, key);
    }
    if (group.flags.has('confirm-loaded-key') && !confirmed.has(key.keyid)) {
      await terminalConfirm(`Loaded public signing identity ${key.keyid}. No independent check.`, key.keyid, interaction); confirmed.add(key.keyid);
    }
    if (provider.publicSpkiDer && provider.publicSpkiDer !== key.publicKey) throw new Error('ADOPT_LOADED_KEY_MISMATCH');
    provider.publicSpkiDer = key.publicKey;
  }
  for (const archive of prepared.project.archivedTrust) if (!archivedHistory(archive).parsed) {
    for (const provider of prepared.registry.providers.filter(provider => Object.values(prepared.project.routine).some(binding => binding?.providerRef === provider.id))) {
      const keyId = `sha256:${publicKeyFingerprint(provider.publicSpkiDer)}`;
      if (!archivedHistory(archive).blockedSpkis.includes(keyId)) archivedHistory(archive).blockedSpkis.push(keyId);
    }
  }
  for (const archive of prepared.project.archivedTrust) snapshotArchiveHistory(archive, prepared.files);
  prepared.plan.registryAfter = byteDigest(Buffer.from(canonicalJson(prepared.registry) + '\n'));
  prepared.plan.affectedProjects[0].afterRecordDigest = objectDigest(prepared.project);
  sealOperation(prepared);
  validateRegistry(prepared.registry);
  await terminalConfirm(escapePublicText(JSON.stringify(prepared.plan, null, 2)), objectDigest(prepared.plan), interaction);
}
