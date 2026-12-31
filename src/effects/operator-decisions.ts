/** Rehearsal answers are evidence only. The private host receipt holds the
 * reviewed text. Each public record commits to the entire batch and its position. */
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { createDecisionRecord, OPERATOR_DECISION_SCHEMA, verifyDecisionChain, withDecisionProof,
  type OperatorDecisionRecord } from '../audit/operator-decision.js';
import { redactText } from '../governance/redaction.js';
import { canonicalJson, isRecord, publicKeyFingerprint } from '../security/artifact-trust.js';
import { auditLimit, pinDecisionAudit, readDecisionFile } from './decision-audit-file.js';
import { approvalReceipt, assertApprovalWindow, assertDetachedHost, canonicalApprovalBytes, consumeDecisionApproval, createHumanApproval,
  verifyHumanApproval, withApprovalAuthority, type ApprovalReceipt, type HumanApprovalPlan } from './detached-human-approval.js';
import { integrityError, usageError } from './errors.js';
import { openLedger, type Session } from './host.js';
import { signingPreflight } from './host-registry/environment.mjs';
import { assertAccount, checkedFile, missing } from './host-registry/files.mjs';
import { parseProtectedJson } from './host-registry/json.mjs';
import { selectedProvider } from './host-registry/selection.js';
import { readRegistry, withRegistryLock } from './host-registry/store.mjs';
import { assertWorkspaceIdentity } from './host-registry/workspace-identity.mjs';
import { sha256Digest } from './identity.js';
import { activeKey, checkSignature } from './keyring.js';
import { signVerifiedPae } from './keys.js';
import { containsRestrictedMaterial } from './redaction.js';
import { assertSigningKeyActive, assertSigningState, requireKeyring } from './signing-state.js';
import { withLedgerLock } from './store.js';
import type { EffectScope } from './types.js';

const purpose = 'effect.decision.record';
const payloadType = 'application/vnd.aiwg.operator-decision.v1+json';
const authentication = 'detached-ed25519-rehearsal';
const refuse = (reason: string) => integrityError(reason, 'Operator decision refused: ' + reason);
const now = (session: Session) => (session.deps.clock ?? Date.now)();
const digest = (value: unknown) => sha256Digest(canonicalApprovalBytes(value));
interface Answer { id: string; answer: string }
interface Details {
  scope: EffectScope;
  input: string;
  answers: Answer[];
  rehearsalOnly: true;
  reversible: true;
  signerKeyId: string;
  destination: string;
  priorHead: string | null;
}
type Plan = HumanApprovalPlan<Details>;
type Signed = OperatorDecisionRecord & { proof: { nonce: string; index: number; signature: string } };
type Receipt = ApprovalReceipt<Details, Signed[]>;

function answers(value: unknown): Answer[] {
  if (!Array.isArray(value) || !value.length || value.length > 256) throw usageError('Expected 1 to 256 answers', 'invalid-answers');
  const ids = new Set<string>();
  for (const item of value) {
    if (!item || Object.keys(item).length !== 2 || typeof item.id !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(item.id)
      || ids.has(item.id) || typeof item.answer !== 'string' || !item.answer.trim() || item.answer.length > 4096
      || containsRestrictedMaterial(item.id) || containsRestrictedMaterial(item.answer)
      || redactText(item.id).findings.length || redactText(item.answer).findings.length) {
      throw usageError('Expected unique ids and non-secret answers', 'invalid-answers');
    }
    ids.add(item.id);
  }
  return value;
}

// Check scope lexically. The descriptor-relative open checks every path component.
function projectFile(project: string, name: string, output = false) {
  const file = resolve(project, name);
  if (!file.startsWith(project + '/') || !file.endsWith(output ? '.jsonl' : '.json')) throw refuse('decision-path');
  return file;
}

function readAnswers(file: string) {
  const limit = 512 * 1024;
  return answers(parseProtectedJson(readDecisionFile(file, limit, 'input'), limit));
}

function decodeAudit(bytes?: Buffer): OperatorDecisionRecord[] {
  if (!bytes) return [];
  const records: OperatorDecisionRecord[] = [];
  for (let start = 0; start < bytes.length;) {
    const newline = bytes.indexOf(0x0a, start);
    const end = newline === -1 ? bytes.length : newline;
    if (end > start) {
      const record: OperatorDecisionRecord = parseProtectedJson(bytes.subarray(start, end));
      if (!isRecord(record) || typeof record.record_hash !== 'string') throw refuse('decision-record');
      records.push(record);
    }
    start = end + 1;
  }
  return records;
}

function hasSignedMarkers(records: OperatorDecisionRecord[]) {
  return records.some(row => 'proof' in row || row.actor?.authentication === authentication || row.policy_ref === purpose);
}

export function readDecisionAudit(session: Session, name: string, allowMissing = false) {
  const workspace = resolve(session.projectDir);
  const project = realpathSync(workspace);
  const requested = resolve(workspace, name);
  // Only substitute the workspace prefix. Links below it are never signed paths.
  const file = requested.startsWith(workspace + '/') ? project + requested.slice(workspace.length) : requested;
  const kind = file.startsWith(project + '/') ? 'audit' : 'external';
  let bytes: Buffer;
  try {
    bytes = readDecisionFile(file, auditLimit, kind, allowMissing);
  } catch (error) {
    // Legacy chains may use links or writable directories. Keep bounded
    // regular-file checks and never accept signed records on this path.
    try {
      const records = decodeAudit(readDecisionFile(realpathSync(file), auditLimit, 'legacy'));
      if (!hasSignedMarkers(records)) return { file, records };
    } catch { /* Preserve the original path failure. */ }
    throw error;
  }
  return { file, records: decodeAudit(bytes) };
}

async function enrolled(session: Session) {
  assertDetachedHost(session.env);
  const ledger = openLedger(session);
  const ring = await requireKeyring(ledger);
  const key = activeKey(ring);
  // The project keyring alone is never a production trust anchor.
  const selected = session.deps.keyStore ? undefined : await selectedProvider(session);
  if (selected && selected.provider.publicSpkiDer !== key.publicKey) throw refuse('decision-signer-untrusted');
  const routineKeys = new Set(ring.keys.map(entry => entry.keyid));
  for (const provider of selected?.providers ?? []) routineKeys.add(`sha256:${publicKeyFingerprint(provider.publicSpkiDer)}`);
  return { ledger, ring, key, selected, routineKeys };
}

// Public preflight refuses a locked registry. Compare its validated generation
// under the transaction lock after preflight and keep it locked through rename.
async function fenceRegistry(generation: string | undefined, commit: () => void) {
  if (generation === undefined) return commit();
  const paths = assertAccount();
  await withRegistryLock(paths, assertOwned => {
    try { lstatSync(paths.journal); throw refuse('decision-registry-pending'); }
    catch (error) { if (!missing(error)) throw error; }
    if (sha256Digest(checkedFile(paths.registry, paths.account.uid)) !== generation) throw refuse('decision-registry-changed');
    assertOwned();
    commit();
  });
}

type Enrollment = Awaited<ReturnType<typeof enrolled>>;

function checkDetails(plan: Plan, scope: EffectScope, file: string, { routineKeys }: Enrollment) {
  const d = plan.details;
  const humanKey = 'sha256:' + plan.approverKeyId;
  if (!isRecord(d) || Object.keys(d).length !== 8 || d.rehearsalOnly !== true || d.reversible !== true
    || d.destination !== file || typeof d.input !== 'string' || !isRecord(d.scope) || canonicalJson(d.scope) !== canonicalJson(scope)
    || typeof d.signerKeyId !== 'string' || (d.priorHead !== null && typeof d.priorHead !== 'string')
    || d.signerKeyId === humanKey || routineKeys.has(humanKey)) throw refuse('decision-binding');
  try { answers(d.answers); } catch { throw refuse('decision-binding'); }
}

function projection(plan: Plan, batch: string, index: number, timestamp: string, previous: string | null) {
  const context = { batch, index, rehearsalOnly: true, reversible: true };
  const promptId = digest({ purpose, nonce: plan.nonce, index });
  return createDecisionRecord({
    event_id: digest({ purpose, batch, index }), timestamp, kind: 'approval', outcome: 'approved',
    actor: { id: plan.approverKeyId, type: 'human', authentication },
    reason: 'Record a reversible rehearsal answer only. No execution or permissions.',
    context, classification: 'confidential', correlation: { prompt_id: promptId },
    policy_ref: purpose, redacted_fields: ['answer', 'id'],
  }, previous);
}

function validateBatch(session: Session, file: string, enrollment: Enrollment, receipt: Receipt, previous: string | null) {
  const { plan, signature, at, result } = receipt;
  verifyHumanApproval(plan, signature, purpose, realpathSync(session.projectDir), Date.parse(at), session.deps.approvalTestHost);
  checkDetails(plan, session.scope, file, enrollment);
  const d = plan.details;
  if (d.priorHead !== previous || !Array.isArray(result) || result.length !== d.answers.length) throw refuse('decision-batch');
  const batch = digest({ plan, signature });
  for (const [index, record] of result.entries()) {
    if (!isRecord(record) || !isRecord(record.proof) || typeof record.proof.signature !== 'string') throw refuse('decision-signature');
    const body = projection(plan, batch, index, at, previous);
    const proof = { index, nonce: plan.nonce, signature: record.proof.signature };
    if (canonicalJson(record) !== canonicalJson(withDecisionProof(body, proof))
      || checkSignature(enrollment.ring, d.signerKeyId, proof.signature, payloadType, canonicalApprovalBytes(body), at) !== 'ok') {
      throw refuse('decision-signature');
    }
    previous = record.record_hash;
  }
}

export async function verifyOperatorDecisions(session: Session, file: string, records: OperatorDecisionRecord[]) {
  if (!records.every(isRecord)) throw refuse('decision-record');
  const chain = verifyDecisionChain(records);
  if (!chain.ok) return { ...chain, signed: false };
  const signed = hasSignedMarkers(records);
  if (records.some(row => row.schema_version !== OPERATOR_DECISION_SCHEMA)
    || new Set(records.map(row => row.event_id)).size !== records.length) throw refuse('decision-record');
  if (!signed) return { ok: true, signed: false };
  const project = realpathSync(session.projectDir);
  projectFile(project, file, true);
  // Report missing evidence even on a host with no account registry yet.
  assertDetachedHost(session.env);
  let enrollment: Enrollment | undefined;
  for (const { receipt, previous } of priorBatches(session, project, records)) {
    enrollment ??= await enrolled(session);
    validateBatch(session, file, enrollment, receipt, previous);
  }
  return { ok: true, signed: true };
}

function* priorBatches(session: Session, project: string, records: OperatorDecisionRecord[]) {
  let offset = 0;
  const seen = new Set<string>();
  while (offset < records.length) {
    const nonce = (records[offset] as Signed).proof?.nonce;
    if (!nonce || seen.has(nonce)) throw refuse('decision-batch');
    seen.add(nonce);
    const receipt = approvalReceipt<Details, Signed[]>(project, nonce, session.deps.approvalTestHost);
    if (!receipt?.complete) throw refuse('decision-receipt');
    yield { receipt, previous: records[offset - 1]?.record_hash ?? null };
    const end = offset + receipt.result.length;
    if (canonicalJson(records.slice(offset, end)) !== canonicalJson(receipt.result)) throw refuse('decision-batch');
    offset = end;
  }
}

async function priorRecords(session: Session, file: string, records: OperatorDecisionRecord[]) {
  if (records.length) {
    const status = await verifyOperatorDecisions(session, file, records);
    if (!status.ok || !status.signed) throw refuse('decision-prior-chain');
  }
  return records;
}

export async function planDecisions(session: Session, input: string, out: string, approverKeyId?: string) {
  const enrollment = await enrolled(session);
  const { key, ring, ledger } = enrollment;
  assertSigningKeyActive(ring, key, ledger.now());
  const project = realpathSync(session.projectDir);
  const destination = projectFile(project, out, true);
  const audit = pinDecisionAudit(destination);
  let prior: OperatorDecisionRecord[];
  try { prior = await priorRecords(session, destination, decodeAudit(audit.read())); }
  finally { audit.close(); }
  const source = projectFile(project, input);
  const plan = createHumanApproval<Details>(purpose, project, {
    scope: session.scope, input: source, answers: readAnswers(source), rehearsalOnly: true, reversible: true,
    signerKeyId: key.keyid, destination, priorHead: prior.at(-1)?.record_hash ?? null,
  }, now(session), approverKeyId, session.deps.approvalTestHost);
  checkDetails(plan, session.scope, destination, enrollment);
  return plan;
}

export async function recordDecisions(session: Session, planPath: string, approval: string, out: string) {
  assertDetachedHost(session.env);
  const project = realpathSync(session.projectDir);
  const planLimit = 1024 ** 2;
  const plan: Plan = parseProtectedJson(readDecisionFile(resolve(project, planPath), planLimit, 'external'), planLimit);
  const signature = readDecisionFile(resolve(project, approval), 1024, 'external').toString('utf8').trim();
  const file = projectFile(project, out, true);
  const test = session.deps.approvalTestHost;
  // Public enrollment reads refuse any lock. Only recording may run the
  // registry's dead-owner recovery, which still refuses pending journals.
  if (!session.deps.keyStore && existsSync(assertAccount().lock)) {
    signingPreflight(session.env);
    await readRegistry();
  }
  const enrollment = await enrolled(session);
  const { ledger, ring, key, selected } = enrollment;
  const checkInputs = () => {
    assertDetachedHost(session.env);
    checkDetails(plan, session.scope, file, enrollment);
    if (plan.details.signerKeyId !== key.keyid || canonicalJson(readAnswers(projectFile(project, plan.details.input)))
      !== canonicalJson(plan.details.answers)) throw refuse('decision-input-changed');
  };
  const checkPublication = () => {
    checkInputs();
    verifyHumanApproval(plan, signature, purpose, project, now(session), test);
    if (selected) {
      let current: string;
      try {
        assertWorkspaceIdentity(selected.project);
        current = realpathSync(session.projectDir);
      } catch { throw refuse('decision-workspace-changed'); }
      if (current !== project || selected.project.workspace.path !== project) throw refuse('decision-workspace-changed');
    }
    // No asynchronous work or I/O between this clock sample and rename.
    const at = now(session);
    assertApprovalWindow(plan, at);
    assertSigningKeyActive(ring, key, new Date(at).toISOString());
  };
  const audit = pinDecisionAudit(file);
  try {
    const result = await consumeDecisionApproval<Details, Signed[]>({
      plan, signature, purpose, project, now: () => now(session), test,
      async prepare(at) {
        checkDetails(plan, session.scope, file, enrollment);
        const prior = await priorRecords(session, file, decodeAudit(audit.read()));
        let previous = prior.at(-1)?.record_hash ?? null;
        if (previous !== plan.details.priorHead) throw refuse('decision-stale-head');
        await assertSigningState(ledger, ring, key);
        verifyHumanApproval(plan, signature, purpose, project, now(session), test);
        checkInputs();
        const batch = digest({ plan, signature });
        const signer = await ledger.signer();
        try {
          const rows: Signed[] = [];
          for (const index of plan.details.answers.keys()) {
            const body = projection(plan, batch, index, at, previous);
            const signature = await signVerifiedPae(signer, payloadType, canonicalApprovalBytes(body), key);
            const row = withDecisionProof(body, { index, nonce: plan.nonce, signature });
            rows.push(row);
            previous = row.record_hash;
          }
          return rows;
        } finally { await signer.dispose(); }
      },
      async alreadyPublished(receipt) {
        const bytes = audit.read();
        if (!bytes) return false;
        const records = decodeAudit(bytes);
        const rows = receipt.result;
        if (!Array.isArray(rows) || !rows.length) throw refuse('decision-batch');
        if (canonicalJson(records.slice(-rows.length)) !== canonicalJson(rows)) return false;
        const prior = await priorRecords(session, file, records.slice(0, -rows.length));
        validateBatch(session, file, enrollment, receipt, prior.at(-1)?.record_hash ?? null);
        if (!audit.read()?.equals(bytes)) return false;
        // The previous recorder may have died between rename and directory sync.
        audit.syncDirectory();
        return true;
      },
      async publish(receipt) {
        const bytes = audit.read();
        const prior = await priorRecords(session, file, decodeAudit(bytes));
        validateBatch(session, file, enrollment, receipt, prior.at(-1)?.record_hash ?? null);
        const contents = prior.concat(receipt.result).map(canonicalJson).join('\n') + '\n';
        await audit.publish(bytes, contents, commit => withLedgerLock(ledger.paths(), 'keyring', ledger.lockTimeoutMs, async () => {
          await assertSigningState(ledger, ring, key);
          await fenceRegistry(selected?.generation, () => withApprovalAuthority(test, () => {
            // Staging may have overlapped revocation of any earlier approver.
            for (const batch of priorBatches(session, project, prior)) {
              validateBatch(session, file, enrollment, batch.receipt, batch.previous);
            }
            commit(checkPublication);
          }));
        }, { reclaimDeadOwner: true }));
      },
    });
    return result.map(record => ({ operatorDecisionEventId: record.event_id, operatorDecisionRecordHash: record.record_hash }));
  } finally { audit.close(); }
}
