import { validLegacyRoot } from './legacy-root.js';
import { parsePublicTrustRoot } from '../../security/trust-authoring.js';
import { shellCommand } from './arguments.js';
import { parsePublicTrustState } from './trust-state.js';
// Public legacy inventory freezes every subsystem without opening a private signing source.
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Session } from '../host.js';
import { getConfigPath } from '../../config/control-config-path.js';
import { projectAiwgPath } from '../../config/project-artifacts.js';
import { parsePublicJson, readPublicFile } from '../../security/trust-public-io.js';
import { sha256 } from '../../security/artifact-trust.js';
import { assertKeyring, activeKey } from '../keyring.js';
import { SUBSYSTEMS } from './arguments.js';
import type { HostLegacySelector, HostSubsystem } from './schema-types.js';
import { readDiagnosticRegistry } from './public-view.js';
import { publicWorkerChannel } from '../../security/trust-host-read.mjs';
export const byteDigest = (bytes: Uint8Array) => `sha256:${sha256(bytes)}`;
export function optionalPublic(file: string): Buffer | null {
  try { return readPublicFile(file); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}
export function legacySelector(session: Session): HostLegacySelector {
  const provider = session.config.keyProvider ?? {};
  if (provider.type === 'registered') throw new Error('Registered selection requires ordinary enroll/rebind');
  if (provider.type === 'file') {
    if (!provider.path) throw new Error('File provider needs a path');
    return { kind: 'file', path: resolve(session.projectDir, provider.path) };
  }
  if (provider.type && provider.type !== 'credential-store') throw new Error('Unknown legacy provider');
  return { kind: 'keychain', service: provider.service ?? 'effects.aiwg.io', account: session.account };
}
export function publicRing(session: Session) {
  const bytes = optionalPublic(projectAiwgPath(session.projectDir, 'effects', session.scope.subsystem, 'keyring.json'));
  if (!bytes) return null;
  const ring = parsePublicJson(bytes); assertKeyring(ring, session.scope);
  return { bytes, ring, key: activeKey(ring) };
}
export async function legacyInventory(workspace: string, current: HostSubsystem = 'custom') {
  const { effectSession } = await import('../host.js');
  const sessions = await Promise.all(SUBSYSTEMS.map(subsystem => effectSession(workspace, subsystem)));
  return sessions.map(session => ({ session, subsystem: session.scope.subsystem, selector: legacySelector(session), ring: publicRing(session),
    required: session.scope.subsystem === current }));
}
export type AdoptionGuidance = { kind: 'adopt' | 'repin' | 'redacted'; argv: string[] }
  | { kind: 'policy-refused'; argv: string[]; detail: string };
export const policyRefusedNext = 'Prepare an externally signed N+1 root that meets the adoption rules, then adopt it with the command below. Replace --next-root with its absolute path and --expected-next-root-sha256 with its independently checked SHA-256 fingerprint. The adoption preview names changed or new roles; those roles stay unapproved on this host and cannot be used for approvals until strict approval enrollment is available.';
export async function adoptionArgv(session: Session, trustPaths?: { root: string; state: string }): Promise<AdoptionGuidance> {
  if (publicWorkerChannel()) return { kind: 'redacted', argv: [] };
  const workspace = realpathSync(session.projectDir);
  const config = optionalPublic(getConfigPath(workspace));
  const view = readDiagnosticRegistry();
  const result = ['aiwg', 'effect', 'keys', 'adopt', '--workspace', workspace, '--tenant', session.scope.tenant, '--project', session.scope.project,
    '--expected-config-digest', byteDigest(config ?? Buffer.alloc(0)), '--expected-registry-digest', view?.digest ?? 'absent'];
  const root = trustPaths?.root ?? projectAiwgPath(workspace, 'security', 'artifact-trust-root.json');
  const state = trustPaths?.state ?? projectAiwgPath(workspace, 'security', 'artifact-trust-state.json');
  const rootBytes = optionalPublic(root), stateBytes = optionalPublic(state);
  let policyRefused = false;
  if (!rootBytes && !stateBytes) result.push('--trust', 'none');
  else {
    const validRoot = !!rootBytes && validLegacyRoot(rootBytes);
    const accepted = view?.registry.projects.find(project => project.workspace.path === workspace)?.acceptedRoot;
    if (rootBytes && accepted && sha256(rootBytes) === accepted.rootSha256) {
      const body = parsePublicJson(rootBytes) as { signed: { expiresAt: string } };
      if (Date.now() >= Date.parse(body.signed.expiresAt)) return { kind: 'repin', argv: ['aiwg', 'verify', 'trust', 'repin', '--workspace', workspace, '--previous-root', root] };
    }
    if (validRoot) {
      try { parsePublicTrustRoot(rootBytes!); }
      catch { policyRefused = true; result.push('--next-root', resolve(workspace, 'next-root.json'), '--expected-next-root-sha256', 'REPLACE_WITH_CHECKED_NEXT_ROOT_SHA256'); }
    }
    result.push('--trust', validRoot ? 'existing' : 'archive-invalid', '--trust-root', root, '--trust-state', state);
    if (validRoot) {
      const body = parsePublicJson(rootBytes!) as { signed: { version: number } };
      result.push('--expected-root-sha256', sha256(rootBytes!), '--expected-root-version', String(body.signed.version));
      let matched = false;
      try { const parsed = parsePublicTrustState(stateBytes!); matched = parsed.rootSha256 === sha256(rootBytes!) && parsed.rootVersion === body.signed.version; } catch { /* explicit repair prerequisite */ }
      if (!matched) result.push('--repair-state', '--expected-state-file-digest', stateBytes ? byteDigest(stateBytes) : 'absent');
    } else result.push('--expected-root-file-digest', rootBytes ? byteDigest(rootBytes) : 'absent', '--expected-state-file-digest', stateBytes ? byteDigest(stateBytes) : 'absent', '--archive-reason', 'archive invalid legacy trust; end its approval authority');
  }
  for (const item of await legacyInventory(workspace, session.scope.subsystem)) {
    result.push('--subsystem', item.subsystem);
    if (!item.ring && !item.required) { result.push('--dormant'); continue; }
    const source = item.selector;
    result.push('--id', `legacy-${item.subsystem}`, '--kind', source.kind);
    if (source.kind === 'file') result.push('--path', source.path);
    else result.push('--service', source.service, '--account', source.account);
    result.push(...(item.ring ? ['--expected-keyid', item.ring.key.keyid] : ['--confirm-loaded-key']));
  }
  result.push('--interactive');
  if (policyRefused) return { kind: 'policy-refused', argv: [], detail: `The signed, current legacy root is refused by adoption policy. ${policyRefusedNext}\n${shellCommand(result)}` };
  return { kind: 'adopt', argv: result };
}
export function upgradeText(guidance: AdoptionGuidance): string {
  if (guidance.kind === 'policy-refused') return guidance.detail;
  const { argv } = guidance;
  const quoted = shellCommand(argv);
  return 'This project sets its own signing key location, so AIWG 2026.12.7 needs you to approve that location once on this computer.\n'
    + 'Headless signing jobs stop until this command runs outside a worker. Earlier approvals stay valid; strict approvals remain off.\n'
    + 'Signing stopped before reading the key.\n' + (argv.length ? `Next: ${quoted}` : 'Operator action required; signing locations are redacted.');
}
