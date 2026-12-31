/** Rehearsal answers are evidence only. The private host receipt holds the
 * reviewed text. Each public record commits to the entire batch and its position. */
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createDecisionRecord, OPERATOR_DECISION_SCHEMA, verifyDecisionChain, withDecisionProof,
  type OperatorDecisionRecord } from '../audit/operator-decision.js';
import { redactText } from '../governance/redaction.js';
import { canonicalJson } from '../security/artifact-trust.js';
import { approvalReceipt, assertDetachedHost, canonicalApprovalBytes, consumeHumanApproval, createHumanApproval,
  verifyHumanApproval, type ApprovalReceipt, type HumanApprovalPlan } from './detached-human-approval.js';
import { integrityError, usageError } from './errors.js';
import { openLedger, type Session } from './host.js';
import { missing } from './host-registry/files.mjs';
import { parseProtectedJson } from './host-registry/json.mjs';
import { selectedProvider } from './host-registry/selection.js';
import { sha256Digest } from './identity.js';
import { activeKey, checkSignature } from './keyring.js';
import { signVerifiedPae } from './keys.js';
import { containsRestrictedMaterial } from './redaction.js';
import { assertSigningKeyActive, assertSigningState, requireKeyring } from './signing-state.js';
import { replaceFile } from './store.js';
import type { EffectKeyring, EffectScope } from './types.js';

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

// Only regular, unaliased files in the reviewed workspace may become audit destinations.
function projectFile(project: string, name: string, output = false) {
  const file = resolve(project, name);
  if (!file.startsWith(project + '/') || realpathSync(dirname(file)) !== dirname(file)
    || !file.endsWith(output ? '.jsonl' : '.json')) throw refuse('decision-path');
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.nlink !== 1 || output && st.uid !== process.getuid!()) throw refuse('decision-path');
  } catch (error) { if (!output || !missing(error)) throw error; }
  return file;
}

function readAnswers(file: string) {
  return answers(parseProtectedJson(readFileSync(file), 512 * 1024));
}

export function readDecisionAudit(file: string, allowMissing = false): OperatorDecisionRecord[] {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file)).split('\n').filter(Boolean).map(line => parseProtectedJson(Buffer.from(line)));
  } catch (error) {
    if (allowMissing && missing(error)) return [];
    throw usageError('Could not read operator-decision JSONL', 'decisions-unreadable');
  }
}

async function enrolled(session: Session) {
  assertDetachedHost(session.env);
  const ledger = openLedger(session);
  const ring = await requireKeyring(ledger);
  const key = activeKey(ring);
  // The project keyring alone is never a production trust anchor.
  if (!session.deps.keyStore && (await selectedProvider(session)).provider.publicSpkiDer !== key.publicKey) throw refuse('decision-signer-untrusted');
  return { ledger, ring, key };
}

function checkDetails(plan: Plan, scope: EffectScope, file: string) {
  const d = plan.details;
  if (Object.keys(d).length !== 8 || d.rehearsalOnly !== true || d.reversible !== true || d.destination !== file
    || canonicalJson(d.scope) !== canonicalJson(scope) || typeof d.input !== 'string'
    || d.signerKeyId === 'sha256:' + plan.approverKeyId) throw refuse('decision-binding');
  answers(d.answers);
}

function projection(plan: Plan, batch: string, index: number, timestamp: string, previous: string | null) {
  const context = { batch, index, answerDigest: digest(plan.details.answers[index]), rehearsalOnly: true, reversible: true };
  return createDecisionRecord({
    event_id: digest({ purpose, batch, index }), timestamp, kind: 'approval', outcome: 'approved',
    actor: { id: plan.approverKeyId, type: 'human', authentication },
    reason: 'Record a reversible rehearsal answer only. No execution or permissions.',
    context, classification: 'confidential', correlation: { prompt_id: context.answerDigest },
    policy_ref: purpose, redacted_fields: ['answer', 'id'],
  }, previous);
}

function validateBatch(session: Session, file: string, ring: EffectKeyring, receipt: Receipt, previous: string | null) {
  const { plan, signature, at, result } = receipt;
  verifyHumanApproval(plan, signature, purpose, realpathSync(session.projectDir), Date.parse(at), session.deps.approvalTestHost);
  checkDetails(plan, session.scope, file);
  const d = plan.details;
  if (d.priorHead !== previous || result.length !== d.answers.length) throw refuse('decision-batch');
  const batch = digest(plan);
  for (const [index, record] of result.entries()) {
    const body = projection(plan, batch, index, at, previous);
    const proof = { index, nonce: plan.nonce, signature: record.proof.signature };
    if (canonicalJson(record) !== canonicalJson(withDecisionProof(body, proof))
      || checkSignature(ring, d.signerKeyId, proof.signature, payloadType, canonicalApprovalBytes(body), at) !== 'ok') {
      throw refuse('decision-signature');
    }
    previous = record.record_hash;
  }
}

export async function verifyOperatorDecisions(session: Session, file: string, records: OperatorDecisionRecord[]) {
  if (records.some(row => !row || typeof row !== 'object')) throw refuse('decision-record');
  const chain = verifyDecisionChain(records);
  if (!chain.ok) return { ...chain, signed: false };
  const signed = records.some(row => 'proof' in row || row.actor?.authentication === authentication || row.policy_ref === purpose);
  if (records.some(row => row.schema_version !== OPERATOR_DECISION_SCHEMA)
    || new Set(records.map(row => row.event_id)).size !== records.length) throw refuse('decision-record');
  if (!signed) return { ok: true, signed: false };
  const project = realpathSync(session.projectDir);
  projectFile(project, file, true);
  const { ring } = await enrolled(session);
  let offset = 0;
  const seen = new Set<string>();
  while (offset < records.length) {
    const nonce = (records[offset] as Signed).proof?.nonce;
    if (!nonce || seen.has(nonce)) throw refuse('decision-batch');
    seen.add(nonce);
    const receipt = approvalReceipt<Details, Signed[]>(project, nonce, session.deps.approvalTestHost);
    if (!receipt || receipt.complete !== true || receipt.plan.nonce !== nonce) throw refuse('decision-receipt');
    validateBatch(session, file, ring, receipt, records[offset - 1]?.record_hash ?? null);
    const end = offset + receipt.result.length;
    if (canonicalJson(records.slice(offset, end)) !== canonicalJson(receipt.result)) throw refuse('decision-batch');
    offset = end;
  }
  return { ok: true, signed: true };
}

async function priorRecords(session: Session, file: string) {
  const records = readDecisionAudit(file, true);
  if (records.length) {
    const status = await verifyOperatorDecisions(session, file, records);
    if (!status.ok || !status.signed) throw refuse('decision-prior-chain');
  }
  return records;
}

export async function planDecisions(session: Session, input: string, out: string, approverKeyId?: string) {
  const { key, ring, ledger } = await enrolled(session);
  assertSigningKeyActive(ring, key, ledger.now());
  const project = realpathSync(session.projectDir);
  const destination = projectFile(project, out, true);
  const prior = await priorRecords(session, destination);
  const source = projectFile(project, input);
  const plan = createHumanApproval<Details>(purpose, project, {
    scope: session.scope, input: source, answers: readAnswers(source), rehearsalOnly: true, reversible: true,
    signerKeyId: key.keyid, destination, priorHead: prior.at(-1)?.record_hash ?? null,
  }, now(session), approverKeyId, session.deps.approvalTestHost);
  checkDetails(plan, session.scope, destination);
  return plan;
}

export async function recordDecisions(session: Session, planPath: string, approval: string, out: string) {
  assertDetachedHost(session.env);
  const project = realpathSync(session.projectDir);
  const plan: Plan = parseProtectedJson(readFileSync(resolve(project, planPath)));
  const signature = readFileSync(resolve(project, approval), 'utf8').trim();
  const file = projectFile(project, out, true);
  const test = session.deps.approvalTestHost;
  const { ledger, ring, key } = await enrolled(session);
  const check = async () => {
    assertDetachedHost(session.env);
    await assertSigningState(ledger, ring, key);
    verifyHumanApproval(plan, signature, purpose, project, now(session), test);
    checkDetails(plan, session.scope, projectFile(project, file, true));
    if (plan.details.signerKeyId !== key.keyid || canonicalJson(readAnswers(projectFile(project, plan.details.input)))
      !== canonicalJson(plan.details.answers)) throw refuse('decision-input-changed');
  };
  const result = await consumeHumanApproval<Details, Signed[]>({
    plan, signature, purpose, project, now: () => now(session), test,
    async prepare(at) {
      checkDetails(plan, session.scope, file);
      const prior = await priorRecords(session, file);
      let previous = prior.at(-1)?.record_hash ?? null;
      if (previous !== plan.details.priorHead) throw refuse('decision-stale-head');
      await check();
      const batch = digest(plan);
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
    async publish(receipt, recovering) {
      const prior = readDecisionAudit(file, true);
      const rows = receipt.result;
      const published = recovering && canonicalJson(prior.slice(-rows.length)) === canonicalJson(rows);
      if (published) prior.splice(-rows.length);
      if (prior.length && !(await verifyOperatorDecisions(session, file, prior)).signed) throw refuse('decision-prior-chain');
      validateBatch(session, file, ring, receipt, prior.at(-1)?.record_hash ?? null);
      await check();
      const expected = published ? prior.concat(rows) : prior;
      if (canonicalJson(readDecisionAudit(file, true)) !== canonicalJson(expected)) throw refuse('decision-stale-head');
      if (!published) await replaceFile(dirname(file), file, prior.concat(rows).map(canonicalJson).join('\n') + '\n');
    },
  });
  return result.map(record => ({ operatorDecisionEventId: record.event_id, operatorDecisionRecordHash: record.record_hash }));
}
