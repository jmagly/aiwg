// Export uses the existing ledger/checkpoints; verification is a separate pure function.
import { readFile } from 'node:fs/promises';
import { projectAiwgPath } from '../config/project-artifacts.js';
import { canonicalJson, parseTrustRoot, type ArtifactTrustRoot } from '../security/artifact-trust.js';
import { validHitlReceipt } from '../policy/hitl-validation.js';
import { grantDelegationFailure, readAuthorizationTrust, readPinnedAuthorizationTrust } from './authorization-trust.js';
import { integrityError, usageError } from './errors.js';
import { payloadDigest } from './identity.js';
import { assertKeyring } from './keyring.js';
import type { EffectLedger } from './ledger.js';
import { readAllSegments, readKeyring } from './reader.js';
import { readLocalCheckpoints, verifyLedger } from './verify.js';
import type { EffectCheckpoint } from './types.js';
import type { AuthorizationBundle } from './authorization-bundle-types.js';
import { localBundlePolicy } from './authorization-bundle-host.js';
import { requiresHostAcceptance } from './host-registry/host-acceptance.js';
export { verifyAuthorizationBundle } from './authorization-bundle-verifier.js';
export type { AuthorizationBundle } from './authorization-bundle-types.js';

/** Explicit files are host-pinned inputs. Otherwise use the installed root plus its pinned state. */
export async function authorizationBundleTrust(projectDir: string, file?: string,
  now = new Date().toISOString()): Promise<ArtifactTrustRoot> {
  return file ? parseTrustRoot(await readFile(file)) : readPinnedAuthorizationTrust(projectDir, now);
}

export async function exportAuthorizationBundle(ledger: EffectLedger,
  selector: { grant?: string; receipt?: string }): Promise<AuthorizationBundle> {
  if (Boolean(selector.grant) === Boolean(selector.receipt)) throw usageError('Choose --grant or --receipt', 'bundle-selector-invalid');
  if (selector.receipt && !/^sha256:[a-f0-9]{64}$/.test(selector.receipt)) throw usageError('Invalid receipt digest', 'receipt-digest-invalid');
  const verified = await verifyLedger(ledger, { sink: null });
  if (!verified.ok) throw integrityError('authorization-ledger-invalid');
  const trustRoot = await readAuthorizationTrust(ledger.projectDir, ledger.now());
  const keyring = await readKeyring(ledger.paths());
  assertKeyring(keyring, ledger.scope);
  const checkpoint = (await readLocalCheckpoints(ledger.paths())).at(-1)?.value as EffectCheckpoint | undefined;
  if (!checkpoint) throw usageError('Checkpoint the authorization ledger before export', 'bundle-checkpoint-missing');
  const segments = (await readAllSegments(ledger.paths())).filter(segment => segment.lines.length > 0);
  // An older checkpoint could omit a later revocation. Require the current complete snapshot.
  if (segments.length !== checkpoint.writers.length || segments.some(segment => {
    const head = checkpoint.writers.find(entry => entry.writer === segment.writer);
    return segment.torn || !head || segment.lines.length !== head.count
      || segment.lines.at(-1)?.decoded?.line.recordHash !== head.headHash;
  })) throw usageError('Checkpoint the authorization ledger again before export', 'bundle-checkpoint-stale');
  const records = segments.flatMap(segment => segment.lines.map(line => line.decoded!));
  let receipt: AuthorizationBundle['receipt'];
  let grantId = selector.grant;
  if (selector.receipt) {
    const bytes = await readFile(projectAiwgPath(ledger.projectDir, 'effects', 'authorization', `${selector.receipt.slice(7)}.json`));
    const value = JSON.parse(bytes.toString('utf8'));
    if (payloadDigest(bytes) !== selector.receipt || !validHitlReceipt(value) || !value.authorizationGrant) {
      throw integrityError('bundle-receipt-invalid');
    }
    grantId = value.authorizationGrant.grantId;
    const record = records.find(record => record.statement.predicate.kind === 'file.digest'
      && record.statement.predicate.phase === 'intent' && record.statement.predicate.payloadDigest === selector.receipt);
    if (!record) throw usageError('Receipt is not checkpointed', 'bundle-receipt-missing');
    receipt = { bytes: bytes.toString('base64'), recordHash: record.line.recordHash };
  }
  const grants = records.filter(record => record.statement.predicate.authorizationGrant?.grantId === grantId);
  if (grants.length !== 1) throw usageError('Grant is missing or ambiguous', 'bundle-grant-missing');
  const selected = grants[0], grant = selected.statement.predicate.authorizationGrant!;
  const modern = grant.apiVersion === 'authorization-grant.aiwg.io/v3';
  if (!modern && records.some(record => record.line.schemaVersion === 'aiwg.effect.segment-line.v2')) {
    throw usageError('A mixed strict history requires selecting a v3 grant', 'bundle-grant-version-mismatch');
  }
  if (modern && grantDelegationFailure(trustRoot, grant, selected.line.envelope.signatures[0].keyid,
    selected.statement.predicate.recordedAt, ledger.now())) throw integrityError('bundle-grant-authority-invalid');
  const bundle: AuthorizationBundle = {
    schemaVersion: modern ? 'aiwg.authorization-bundle.v2' : 'aiwg.authorization-bundle.v1', rootVersion: trustRoot.signed.version, trustRoot,
    keyring, checkpoint, grantRecordHash: grants[0].line.recordHash,
    inclusion: { segments: segments.map(segment => ({ writer: segment.writer, lines: segment.lines.map(line => line.decoded!.line) })) },
    ...(receipt ? { receipt } : {}),
  };
  if (modern || requiresHostAcceptance(ledger)) await (await localBundlePolicy(bundle, trustRoot, ledger.projectDir, ledger.now()))?.recheck();
  // Keep the wire document deterministic; no unsigned export time is used as evidence.
  return JSON.parse(canonicalJson(bundle)) as AuthorizationBundle;
}
