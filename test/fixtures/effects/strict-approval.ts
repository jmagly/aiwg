// Fixture-only issuance of the reader-first formats; product writers deliberately refuse them.
import { sign } from 'node:crypto';
import { canonicalJson, dssePae } from '../../../src/security/artifact-trust.js';
import { APPROVAL_PAYLOAD_TYPE } from '../../../src/effects/authorization-approval.js';
import { authorizationGrantIdentity, type AuthorizationGrantV3 } from '../../../src/effects/authorization-grant.js';
import { effectId, payloadDigest } from '../../../src/effects/identity.js';
import { keyringDigest } from '../../../src/effects/keyring.js';
import { LedgerSigningKey } from '../../../src/effects/keys.js';
import { decodeSegmentLine, recordHashFor } from '../../../src/effects/records.js';
import { CHECKPOINT_PAYLOAD_TYPE, STATEMENT_PAYLOAD_TYPE, type EffectSegmentLine, type EffectStatement } from '../../../src/effects/types.js';
import type { AuthorizationBundle } from '../../../src/effects/authorization-bundle-types.js';
import { checkpointBody } from '../../../src/effects/verify.js';
import { testKey } from '../../unit/effects/helpers.js';
import { bundleFixture } from './build-bundle-fixtures.js';
import { signedRoot } from './authorization-trust.js';

export const strictAt = '2026-09-24T10:00:02Z';
export function fixtureProof(grant: AuthorizationGrantV3, routineKeyId: string,
  patch: Record<string, unknown> = {}, encode = canonicalJson, keyLabel = 'approval'): void {
  const { approvalProof: _proof, ...body } = grant;
  const payload = { schemaVersion: 'aiwg.authorization-approval.v1', grantDigest: payloadDigest(canonicalJson(body)), routineKeyId,
    workspaceDigest: payloadDigest(grant.scope.targets.find(t => t.startsWith('workspace:'))!.slice(10)),
    nonce: Buffer.alloc(32, 7).toString('base64'), signedAt: grant.createdAt, ...patch };
  const bytes = Buffer.from(encode(payload));
  grant.approvalProof = { payloadType: APPROVAL_PAYLOAD_TYPE, payload: bytes.toString('base64'),
    signatures: [{ keyid: grant.keyId, sig: sign(null, dssePae(APPROVAL_PAYLOAD_TYPE, bytes), testKey(keyLabel)).toString('base64') }] };
}
export function fixtureLine(statement: EffectStatement, label = 'a', modern = true): EffectSegmentLine {
  const bytes = Buffer.from(canonicalJson(statement));
  return { schemaVersion: modern ? 'aiwg.effect.segment-line.v2' : 'aiwg.effect.segment-line.v1',
    writer: statement.predicate.writer, seq: statement.predicate.seq, recordHash: recordHashFor(bytes),
    envelope: { payloadType: STATEMENT_PAYLOAD_TYPE, payload: bytes.toString('base64'),
      signatures: [{ keyid: new LedgerSigningKey(testKey(label)).keyid,
        sig: sign(null, dssePae(STATEMENT_PAYLOAD_TYPE, bytes), testKey(label)).toString('base64') }] } };
}
export function fixtureCheckpoint(bundle: AuthorizationBundle, label = 'a'): void {
  const checkpoint = bundle.checkpoint;
  checkpoint.writers = bundle.inclusion.segments.map(s => ({ writer: s.writer, segment: `segments/${s.writer}.jsonl`,
    count: s.lines.length, headHash: s.lines.at(-1)!.recordHash }));
  checkpoint.root = payloadDigest(canonicalJson(checkpoint.writers));
  checkpoint.keyringDigest = keyringDigest(bundle.keyring);
  checkpoint.signatures = [{ keyid: new LedgerSigningKey(testKey(label)).keyid,
    sig: sign(null, dssePae(CHECKPOINT_PAYLOAD_TYPE, Buffer.from(canonicalJson(checkpointBody(checkpoint)))), testKey(label)).toString('base64') }];
}
export function fixtureStatement(bundle: AuthorizationBundle): EffectStatement {
  return JSON.parse(Buffer.from(bundle.inclusion.segments[0].lines.at(-1)!.envelope.payload, 'base64').toString('utf8'));
}
export function fixtureReplace(bundle: AuthorizationBundle, statement: EffectStatement, label = 'a'): void {
  statement.predicate.payloadDigest = payloadDigest(canonicalJson(statement.predicate.authorizationGrant));
  const line = fixtureLine(statement, label);
  bundle.inclusion.segments[0].lines[bundle.inclusion.segments[0].lines.length - 1] = line;
  bundle.grantRecordHash = line.recordHash; fixtureCheckpoint(bundle, label);
}
export async function strictBundleFixture(workspace = '/synthetic/workspace'): Promise<AuthorizationBundle> {
  const bundle = await bundleFixture();
  const old = decodeSegmentLine(JSON.stringify(bundle.inclusion.segments[0].lines[0]));
  if ('failure' in old) throw new Error(old.failure);
  const statement = structuredClone(old.statement), p = statement.predicate;
  const grant = { ...p.authorizationGrant!, apiVersion: 'authorization-grant.aiwg.io/v3' } as AuthorizationGrantV3;
  grant.grantId += '-strict';
  Object.assign(p, authorizationGrantIdentity(grant.grantId));
  statement.subject = [{ name: p.target!, digest: { sha256: payloadDigest(p.target!).slice(7) } }];
  p.effectId = effectId({ scope: p.scope, ...authorizationGrantIdentity(grant.grantId) });
  const approval = new LedgerSigningKey(testKey('approval'));
  grant.keyId = approval.keyid; grant.signer = { principal: 'approval', keyId: approval.keyid };
  grant.scope.targets = ['repo:example/repo', `workspace:${workspace}`];
  grant.constraints.conditions = [];
  fixtureProof(grant, old.line.envelope.signatures[0].keyid);
  bundle.trustRoot.signed.identities.push({ id: 'approval', independenceGroup: 'approval', kind: 'public-key',
    algorithm: 'ed25519', publicKey: approval.publicKey });
  bundle.trustRoot.signed.delegations[0].keyIds = ['approval']; signedRoot(bundle.trustRoot);
  p.schemaVersion = 'aiwg.effect.record.v2'; statement.predicateType = 'https://aiwg.io/attestations/effect/v2';
  p.seq = 1; p.prev = old.line.recordHash; p.authorizationGrant = grant;
  bundle.inclusion.segments[0].lines.push(fixtureLine(statement));
  bundle.schemaVersion = 'aiwg.authorization-bundle.v2'; fixtureReplace(bundle, statement);
  return bundle;
}

export async function buildStrictApprovalFixtures(): Promise<Map<string, unknown>> {
  const bundle = await strictBundleFixture(), statement = fixtureStatement(bundle);
  const grant = statement.predicate.authorizationGrant as AuthorizationGrantV3;
  const line = bundle.inclusion.segments[0].lines[1];
  return new Map<string, unknown>([
    ['valid/approval.compact.json', grant.approvalProof],
    ['invalid/approval.extra-field.json', { ...grant.approvalProof, publicKey: 'untrusted' }],
    ['valid/grant-v3.complete.json', grant],
    ['invalid/grant-v3.missing-proof.json', Object.fromEntries(Object.entries(grant).filter(([key]) => key !== 'approvalProof'))],
    ['valid/record-v2.statement.json', statement],
    ['valid/record-v2.segment.json', line],
    ['invalid/record-v2.wrong-grant-version.json', { ...statement, predicate: { ...statement.predicate,
      authorizationGrant: { ...grant, apiVersion: 'authorization-grant.aiwg.io/v2' } } }],
    ['valid/bundle-v2.mixed.json', bundle],
    ['invalid/bundle-v2.missing-checkpoint.json', Object.fromEntries(Object.entries(bundle).filter(([key]) => key !== 'checkpoint'))],
  ]);
}
