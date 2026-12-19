// Synthetic registered software identities activate strict policy through the production enrollment owner.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { authoringFixture } from './authorization-trust-authoring.js';
import { authorizationRoot, installAuthorizationRoot } from './authorization-trust.js';
import { testKey } from '../../unit/effects/helpers.js';
import { LedgerSigningKey, staticKeyProvider } from '../../../src/effects/keys.js';
import { initLedgerKeyring, openEffectLedger } from '../../../src/effects/ledger.js';
import { sha256, type ArtifactTrustRoot } from '../../../src/security/artifact-trust.js';
import { parseRegistryArgs } from '../../../src/effects/host-registry/arguments.js';
import { prepareEnrollment } from '../../../src/effects/host-registry/enrollment.js';
import { commitOperation, objectDigest, type PreparedOperation } from '../../../src/effects/host-registry/operation.js';
import { readRegistry } from '../../../src/effects/host-registry/store.mjs';
import { writerInventoryOS } from '../../../src/effects/host-registry/writer-inventory.js';

export async function strictEnrollmentFixture(root = authorizationRoot(['standard'], 'approval'), options: { realProcesses?: boolean } = {}) {
  const h = authoringFixture(), routineKey = new LedgerSigningKey(testKey('a')), approvalKey = new LedgerSigningKey(testKey('approval'));
  const previousPids = writerInventoryOS.pids;
  if (!options.realProcesses) writerInventoryOS.pids = () => [];
  const routinePath = h.registry.providers[0].kind === 'file' ? h.registry.providers[0].path : '';
  const approvalPath = join(h.home, 'approval-key');
  writeFileSync(routinePath, testKey('a').export({ format: 'der', type: 'pkcs8' }).toString('base64'), { mode: 0o600 });
  writeFileSync(approvalPath, testKey('approval').export({ format: 'der', type: 'pkcs8' }).toString('base64'), { mode: 0o600 });
  writeFileSync(join(h.workspace, '.aiwg/aiwg.config'), JSON.stringify({ effects: { tenant: 'local', project: 'effects-project', keyProvider: { type: 'registered', ref: 'routine' } } }), { mode: 0o600 });
  h.registry.providers.push({ id: 'approval', kind: 'file', path: approvalPath, encoding: 'legacy-auto', access: 'read-only',
    publicSpkiDer: approvalKey.publicKey, interaction: 'none', qualification: null, escrowLocations: [] });
  const ledger = openEffectLedger({ projectDir: h.workspace, scope: { tenant: 'local', project: 'effects-project', subsystem: 'custom' }, writer: 'cli', keyProvider: staticKeyProvider(testKey('a')) });
  await initLedgerKeyring(ledger);
  const installed = await installAuthorizationRoot(h.workspace, root, ledger.now());
  const rootBytes = readFileSync(installed.rootFile), stateBytes = readFileSync(installed.stateFile), project = h.registry.projects[0];
  project.acceptedRoot = { rootSha256: sha256(rootBytes), version: root.signed.version }; project.acceptedStateDigest = `sha256:${sha256(stateBytes)}`;
  for (const [kind, bytes] of [['roots', rootBytes], ['states', stateBytes]] as const) {
    mkdirSync(join(h.security, kind), { recursive: true, mode: 0o700 });
    writeFileSync(join(h.security, kind, `${sha256(bytes)}.json`), bytes, { mode: 0o600 });
  }
  h.save();
  const args = async (extra: string[] = []) => ['--workspace', h.workspace, '--principal', 'operator@example.test', '--tier', 'standard',
    '--approval-ref', 'approval', '--delegation', 'operator-standard', '--enable-strict', '--all-writers-upgraded', '--expected-registry-digest', (await readRegistry()).digest, ...extra];
  const prepare = async () => prepareEnrollment(parseRegistryArgs(await args()));
  const enroll = async (prepared?: PreparedOperation) => {
    prepared ??= await prepare();
    return commitOperation(prepared, { method: 'terminal', planDigest: objectDigest(prepared.plan), receiptEffectIds: [], at: new Date().toISOString() });
  };
  return { ...h, root: root as ArtifactTrustRoot, routineKey, approvalKey, approvalPath, ledger, args, prepare, enroll,
    cleanup: () => { writerInventoryOS.pids = previousPids; h.cleanup(); } };
}
