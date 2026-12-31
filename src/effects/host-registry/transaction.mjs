// Registry-last durable publication; authorization is consumed by the existing owner before these locks.
import { join, dirname } from 'node:path';
import { runtime } from './runtime.mjs';
import { refuse } from './errors.mjs';
import { assertAccount, atomicPublish, checkedAncestors, checkedFile, digest, fsyncDirectory, missing } from './files.mjs';
import { canonicalBytes, parseProtectedJson } from './json.mjs';
import { validateRegistry, validateShape } from './schema.mjs';
import { withRegistryLock, readUnlocked, pendingJournal } from './store.mjs';
import { signingPreflight } from './environment.mjs';
import { preimage, matches, publishFiles, verifyFiles, validateFileTargets, verifyDeletionArchives } from './transaction-files.mjs';
const equal = (a, b) => canonicalBytes(a).equals(canonicalBytes(b));
function assertMonotonic(before, after) {
  if (after.revision !== (before?.revision ?? 0) + 1) refuse('REGISTRY_REVISION_CONFLICT');
  if (!before) return;
  const collections = { tools: 'tool', providers: 'provider', credentialInputs: 'credential-input', projects: 'project' };
  for (const [name, kind] of Object.entries(collections)) for (const record of before[name]) {
    if (!after[name].some(next => next.id === record.id) && !after.tombstones.some(t => t.kind === kind && t.id === record.id
      && t.recordDigest === digest(Buffer.from(canonicalBytes(record).toString().trimEnd())))) refuse('REGISTRY_TOMBSTONE_REQUIRED');
  }
  for (const previous of before.projects) {
    const next = after.projects.find(p => p.id === previous.id);
    if (!next) continue;
    if (previous.approvalPolicy === 'strict-independent' && next.approvalPolicy !== previous.approvalPolicy) refuse('REGISTRY_FLOOR_DOWNGRADE');
    if (previous.adminPolicy === 'grant-required' && next.adminPolicy !== previous.adminPolicy) refuse('REGISTRY_FLOOR_DOWNGRADE');
    if (previous.acceptedStateDigest && !next.acceptedStateDigest) refuse('REGISTRY_STATE_PIN_REMOVAL_REFUSED');
    if (previous.acceptedRoot && (!next.acceptedRoot || next.acceptedRoot.version < previous.acceptedRoot.version)) refuse('REGISTRY_FLOOR_DOWNGRADE');
    for (const field of ['archivedTrust', 'retiredApprovals']) for (const entry of previous[field]) {
      if (!next[field].some(value => equal(value, entry))) refuse('REGISTRY_HISTORY_REMOVAL_REFUSED');
    }
    for (const floor of previous.formatFloors) {
      const updated = next.formatFloors.find(f => f.subsystem === floor.subsystem);
      if (!updated || ['minimumBundleVersion', 'minimumGrantVersion', 'v3RecordVersion'].some(key => updated[key] < floor[key])) refuse('REGISTRY_FLOOR_DOWNGRADE');
    }
  }
  for (const guard of before.jevRefusals) if (!after.jevRefusals.some(next => equal(next, guard))) refuse('JEV_GUARD_REMOVAL_REFUSED');
  for (const tombstone of before.tombstones) if (!after.tombstones.some(next => equal(next, tombstone))) refuse('REGISTRY_HISTORY_REMOVAL_REFUSED');
}
function planBindings(journal) {
  validateShape('journal', journal);
  if (!equal(journal.plan.publications, journal.files.map(({ path, beforeDigest, afterDigest }) => ({ path, beforeDigest, afterDigest })))) refuse('HOST_TRANSACTION_PLAN_CONFLICT');
  if (journal.operation !== journal.plan.operation || journal.projectId !== journal.plan.projectId
    || journal.registryBefore !== journal.plan.registryBefore || journal.registryAfter !== journal.plan.registryAfter
    || !equal(journal.acceptedBefore, journal.plan.acceptedBefore) || !equal(journal.acceptedAfter, journal.plan.acceptedAfter)
    || journal.revisionAfter !== journal.revisionBefore + 1
    || journal.authorization.planDigest !== digest(Buffer.from(canonicalBytes(journal.plan).toString().trimEnd()))) refuse('HOST_TRANSACTION_PLAN_CONFLICT');
}
// Both initial apply and forward recovery pass through the same synchronous
// publication boundary. The pending journal stays in place on any refusal.
function publishForward(paths, journal, after, assertOwned, detachedPublication) {
  if (journal.authorization.method !== 'detached-human') {
    publishFiles(paths, journal, true);
    assertOwned();
    atomicPublish(paths.registry, after, paths.account.uid);
    return;
  }
  if (journal.operation !== 'adopt' || !detachedPublication) refuse('DETACHED_APPROVAL_REQUIRED');
  detachedPublication.withLock(() => {
    assertOwned();
    detachedPublication.recheck();
    publishFiles(paths, journal, true);
    atomicPublish(paths.registry, after, paths.account.uid, true, () => {
      verifyFiles(paths, journal, true);
      if ((readUnlocked(paths)?.digest ?? null) !== journal.registryBefore) refuse('REGISTRY_CAS_CONFLICT');
      assertOwned();
      detachedPublication.recheck();
    });
  });
}
function journalChecks(journal, before, after) {
  planBindings(journal);
  if (journal.phase !== 'prepared' || journal.registryBefore !== (before?.digest ?? null) || journal.registryAfter !== digest(after)
    || journal.revisionBefore !== (before?.registry.revision ?? 0)
    || journal.revisionAfter !== parseProtectedJson(after).revision
    || journal.operation !== journal.plan.operation || journal.projectId !== journal.plan.projectId
    || journal.registryBefore !== journal.plan.registryBefore || journal.registryAfter !== journal.plan.registryAfter
    || journal.authorization.planDigest !== digest(Buffer.from(canonicalBytes(journal.plan).toString().trimEnd()))) refuse('HOST_TRANSACTION_PLAN_CONFLICT');
  if (journal.authorization.method === 'administrative' && !journal.authorization.receiptEffectIds.length) refuse('HOST_TRANSACTION_AUTHORIZATION_REQUIRED');
}
/**
 * Caller owns project-control/publication locks in registry -> trust -> sorted publication order.
 * `withProjectLocks` acquires only those locks; `recheck` never signs/consumes a receipt.
 * `snapshotFiles` writes exact file copies inside the provided private attempt directory.
 * No callback is loaded from serialized input.
 */
export async function writeRegistryTransaction({ registry, journal, withProjectLocks, recheck, snapshotFiles, detachedPublication, env = process.env, accountContext }) {
  signingPreflight(env, false, undefined, accountContext);
  const paths = assertAccount(accountContext);
  validateRegistry(registry);
  const after = canonicalBytes(registry);
  if (after.length > 1024 * 1024 || canonicalBytes(journal).length > 1024 * 1024) refuse('REGISTRY_SIZE_LIMIT');
  if (typeof withProjectLocks !== 'function' || typeof recheck !== 'function' || typeof snapshotFiles !== 'function') refuse('HOST_TRANSACTION_OWNER_REQUIRED');
  return withRegistryLock(paths, assertOwned => withProjectLocks(async () => {
    assertOwned();
    if (pendingJournal(paths)) refuse('HOST_TRANSACTION_PENDING');
    const before = readUnlocked(paths);
    assertMonotonic(before?.registry, registry);
    journalChecks(journal, before, after);
    validateFileTargets(paths, journal);
    await recheck(); assertOwned();
    verifyFiles(paths, journal, false);
    // Prepare snapshots before publishing the fixed pending journal. No live mutation before it.
    const fs = runtime.fs;
    const transactionParent = join(paths.security, 'transactions');
    try { fs.mkdirSync(transactionParent, { mode: 0o700 }); fsyncDirectory(paths.security); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    checkedAncestors(transactionParent, paths.account.uid, transactionParent);
    const attempt = join(transactionParent, journal.id);
    fs.mkdirSync(attempt, { mode: 0o700 }); fsyncDirectory(transactionParent);
    await snapshotFiles(attempt);
    if (before) atomicPublish(join(attempt, 'registry-before.json'), before.bytes, paths.account.uid);
    atomicPublish(join(attempt, 'registry-after.json'), after, paths.account.uid);
    validateSnapshots(paths, journal);
    atomicPublish(join(attempt, 'transaction.json'), canonicalBytes(journal), paths.account.uid);
    fsyncDirectory(attempt);
    await recheck(); assertOwned();
    if ((readUnlocked(paths)?.digest ?? null) !== journal.registryBefore) refuse('REGISTRY_CAS_CONFLICT');
    verifyFiles(paths, journal, false);
    atomicPublish(paths.journal, canonicalBytes(journal), paths.account.uid);
    publishForward(paths, journal, after, assertOwned, detachedPublication);
    const committed = { ...journal, phase: 'committed' };
    atomicPublish(paths.journal, canonicalBytes(committed), paths.account.uid);
    if (digest(checkedFile(paths.registry, paths.account.uid)) !== journal.registryAfter) refuse('HOST_TRANSACTION_COMMIT_MISMATCH');
    verifyFiles(paths, journal, true);
    fs.unlinkSync(paths.journal); fsyncDirectory(paths.security);
    return { digest: journal.registryAfter, revision: registry.revision };
  }));
}
function validateSnapshots(paths, journal) {
  planBindings(journal);
  validateFileTargets(paths, journal);
  const directory = join(paths.security, 'transactions', journal.id);
  checkedAncestors(directory, paths.account.uid, directory);
  for (const [name, expected] of [['registry-before.json', journal.registryBefore], ['registry-after.json', journal.registryAfter]]) {
    if (expected === null) continue;
    const bytes = checkedFile(join(directory, name), paths.account.uid);
    if (!matches(bytes, expected)) refuse('HOST_TRANSACTION_SNAPSHOT_INVALID');
    validateRegistry(parseProtectedJson(bytes));
  }
  for (const file of journal.files) for (const [name, expected] of [['beforeCopy', file.beforeDigest], ['afterCopy', file.afterDigest]]) {
    const copy = file[name];
    if (expected === null) { if (copy !== null) refuse('HOST_TRANSACTION_SNAPSHOT_INVALID'); continue; }
    if (!copy || dirname(copy) !== directory || !matches(checkedFile(copy, paths.account.uid, 32 * 1024 * 1024), expected)) refuse('HOST_TRANSACTION_SNAPSHOT_INVALID');
  }
}
/** Explicit recovery only: caller checks trusted host/foreground consent and exact frozen authority. */
export async function resumeRegistryTransaction({ id, withProjectLocks, recheck, detachedPublication, env = process.env, restoreBeforeCommit = false, accountContext }) {
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(id)) refuse('HOST_TRANSACTION_ID_MISMATCH');
  signingPreflight(env, false, undefined, accountContext);
  const paths = assertAccount(accountContext);
  if (typeof withProjectLocks !== 'function' || typeof recheck !== 'function') refuse('HOST_TRANSACTION_OWNER_REQUIRED');
  return withRegistryLock(paths, assertOwned => withProjectLocks(async () => {
    const frozenBytes = checkedFile(join(paths.security, 'transactions', id, 'transaction.json'), paths.account.uid);
    const frozen = validateShape('journal', parseProtectedJson(frozenBytes));
    if (!frozenBytes.equals(canonicalBytes(frozen))) refuse('HOST_TRANSACTION_FROZEN_MISMATCH');
    if (frozen.id !== id || frozen.phase !== 'prepared') refuse('HOST_TRANSACTION_ID_MISMATCH');
    const pending = pendingJournal(paths);
    if (pending && (!['prepared', 'committed'].includes(pending.phase)
      || !checkedFile(paths.journal, paths.account.uid).equals(canonicalBytes({ ...frozen, phase: pending.phase })))) refuse('HOST_TRANSACTION_FROZEN_MISMATCH');
    // A crash can leave phase "prepared" after rename. Classify by the private
    // registry bytes once under lock and never turn cleanup into forward recovery.
    const journal = pending ? { ...frozen, phase: pending.phase } : frozen;
    validateSnapshots(paths, journal);
    const current = readUnlocked(paths)?.digest ?? null;
    const committed = current === journal.registryAfter;
    if (!committed && (!pending || pending.phase === 'committed' || current !== journal.registryBefore)) refuse('REGISTRY_CAS_CONFLICT');
    await recheck(journal, committed); assertOwned();
    if ((readUnlocked(paths)?.digest ?? null) !== current) refuse('REGISTRY_CAS_CONFLICT');
    if (committed) {
      if (restoreBeforeCommit) refuse('HOST_TRANSACTION_ROLLBACK_REFUSED');
      verifyFiles(paths, journal, true);
    } else {
      const forward = !restoreBeforeCommit;
      if (forward) verifyDeletionArchives(paths, journal);
      // Only observed before/after bytes are eligible for exact recovery.
      for (const file of journal.files) {
        const live = preimage(file.path, paths.account.uid);
        if (!matches(live, file.beforeDigest) && !matches(live, file.afterDigest)) refuse('HOST_TRANSACTION_PREIMAGE_CONFLICT');
      }
      const directory = join(paths.security, 'transactions', journal.id);
      const snapshotPath = join(directory, forward ? 'registry-after.json' : 'registry-before.json');
      const expected = forward ? journal.registryAfter : journal.registryBefore;
      const snapshot = expected === null ? null : checkedFile(snapshotPath, paths.account.uid);
      if (!matches(snapshot, expected)) refuse('HOST_TRANSACTION_SNAPSHOT_INVALID');
      if (snapshot) validateRegistry(parseProtectedJson(snapshot));
      if (forward) publishForward(paths, journal, snapshot, assertOwned, detachedPublication);
      else {
        publishFiles(paths, journal, false);
        assertOwned();
        if (snapshot) atomicPublish(paths.registry, snapshot, paths.account.uid);
        else { try { runtime.fs.unlinkSync(paths.registry); } catch (e) { if (!missing(e)) throw e; } fsyncDirectory(paths.security); }
      }
      verifyFiles(paths, journal, forward);
    }
    if (pending) {
      assertOwned();
      if (!checkedFile(paths.journal, paths.account.uid).equals(canonicalBytes(journal))) refuse('HOST_TRANSACTION_FROZEN_MISMATCH');
      runtime.fs.unlinkSync(paths.journal); fsyncDirectory(paths.security);
    }
    return { committed: committed || !restoreBeforeCommit };
  }));
}
