import { assertCaptureSigningAllowed, capturePreparationContext } from './authorization-prepare-context.js';
import { exactWorkspaceTargets, layeredWorkspaces, workspaceTargetsDigest } from './authorization-workspaces.js';
// Consume a prepared native capture once; proof signing precedes the existing index/ledger transaction.
import { randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { canonicalJson, dssePae } from '../security/artifact-trust.js';
import { payloadDigest } from '../effects/identity.js';
import { accountPaths, checkedAncestors, checkedFile } from '../effects/host-registry/files.mjs';
import { assertIssuingRoutineSeparation } from '../effects/host-registry/strict-key-separation.js';
import { hostGrantFailure } from '../effects/host-registry/grant-policy.js';
import { LedgerSigningKey, parseLedgerPrivateKey, signVerifiedPae, assertSigningNotAborted } from '../effects/keys.js';
import { grantDelegationFailure } from '../effects/authorization-trust.js';
import { APPROVAL_PAYLOAD_TYPE, MAX_APPROVAL_PAE_BYTES } from '../effects/authorization-approval.js';
import { assertAuthorizationGrant, type AuthorizationGrant, type AuthorizationGrantV2, type AuthorizationGrantV3 } from '../effects/authorization-grant.js';
import { readAllSegments } from '../effects/reader.js';
import { verifyLedger } from '../effects/verify.js';
import { claimedNativeGrant } from '../effects/authorization-committed.js';
import { recordAuthorizationGrant } from '../effects/authorization-store.js';
import type { EffectLedger, EffectReceipt } from '../effects/ledger.js';
import { loadHitlLayers } from './hitl-config.js';
import { hitlPolicyVersion } from './hitl.js';
import { capturePolicyInputs, assertCapturePolicyInputs } from './authorization-capture-inputs.js';
import { strictCaptureContext } from './authorization-capture-identity.js';
interface FrozenCapture { draft: string; host: string; routine: string; inputs: Map<string, string | null> }
const prepared = new WeakMap<AuthorizationGrant, FrozenCapture>();
const inFlight = new Map<string, { draft: string; result: Promise<EffectReceipt> }>();
export async function sealNativeCapture(ledger: EffectLedger, grant: AuthorizationGrant): Promise<void> {
  const context = strictCaptureContext(ledger);
  if (!context) return;
  if (grant.apiVersion !== 'authorization-grant.aiwg.io/v2') throw new Error('STRICT_CAPTURE_DELEGATION_REQUIRED');
  const host = context.digest, { inputs, loaded } = await capturePolicyInputs(ledger.projectDir);
  const routine = (await ledger.signerIdentity()).keyid;
  if (!exactWorkspaceTargets(grant.scope.targets, layeredWorkspaces(context.project.workspace.path, loaded.layers))) throw new Error('STRICT_CAPTURE_EXACT_WORKSPACE_REQUIRED');
  assertCapturePolicyInputs(inputs);
  if (strictCaptureContext(ledger)?.digest !== host) throw new Error('CAPTURE_INPUT_CHANGED');
  if (!capturePreparationContext(ledger.projectDir)) prepared.set(grant, { draft: canonicalJson(grant), host, routine, inputs });
}
export function isStrictNativeCapture(ledger: EffectLedger, grant: AuthorizationGrant): boolean {
  return prepared.has(grant) || !!strictCaptureContext(ledger);
}
async function existingNativeGrant(ledger: EffectLedger, grant: AuthorizationGrant, requestId: string) {
  if (!(await verifyLedger(ledger)).ok) throw new Error('AUTHORIZATION_HISTORY_UNAVAILABLE');
  const claimed = await claimedNativeGrant(ledger, grant.grantId, grant.provenance.sessionId, requestId);
  if (claimed) return { ...claimed, diagnostic: 'APPROVAL_COMMITTED_CLEANUP_REQUIRED' };
  const matches = (await readAllSegments(ledger.paths())).flatMap(s => s.lines.flatMap(l => {
    const p = l.decoded?.statement.predicate, g = p?.authorizationGrant;
    return p?.phase === 'intent' && g?.apiVersion === 'authorization-grant.aiwg.io/v3'
      && g.provenance.sessionId === grant.provenance.sessionId && g.provenance.nativeEventRef === requestId ? [{ g, p, line: l.decoded!.line }] : [];
  }));
  if (!matches.length) return null;
  if (matches.length !== 1 || matches[0].g.grantId !== grant.grantId) throw new Error('NATIVE_EVENT_CONFLICT');
  const { g, p, line } = matches[0];
  return { effectId: p.effectId, idDerivation: p.idDerivation, phase: 'intent' as const, payloadDigest: p.payloadDigest,
    writer: line.writer, seq: line.seq, recordHash: line.recordHash, idempotent: true, exitCode: 0 as const, grantId: g.grantId };
}
export async function recordStrictNativeGrant(ledger: EffectLedger, draft: AuthorizationGrant, requestId: string, result: unknown,
  options: { signal?: AbortSignal; beforeProof?: () => Promise<void> } = {}): Promise<EffectReceipt> {
  assertCaptureSigningAllowed();
  const confirmation = result as { action?: unknown; content?: { confirm?: unknown } } | null;
  if (confirmation?.action !== 'accept' || confirmation.content?.confirm !== 'confirm') throw new Error('Native confirmation required');
  const identity = canonicalJson(draft), event = canonicalJson([ledger.projectDir, draft.provenance.sessionId, requestId]);
  const running = inFlight.get(event);
  if (running) { if (running.draft !== identity) throw new Error('NATIVE_EVENT_CONFLICT'); return running.result; }
  const frozen = prepared.get(draft);
  // Consumption is synchronous, before any suspension; failures never replay this accepted event.
  prepared.delete(draft);
  const operation = (async () => {
    const existing = await existingNativeGrant(ledger, draft, requestId);
    if (existing) return existing;
    if (!frozen || frozen.draft !== identity || draft.apiVersion !== 'authorization-grant.aiwg.io/v2') throw new Error('FRESH_NATIVE_CAPTURE_REQUIRED');
    assertSigningNotAborted(options.signal);
    const grant = structuredClone(draft) as AuthorizationGrantV2;
    grant.grantedBy.authenticationRef = `mcp-elicitation:${grant.provenance.sessionId}:${requestId}`;
    grant.provenance.nativeEventRef = requestId;
    grant.provenance.userTurnDigest = payloadDigest(JSON.stringify(result));
    const signedAt = ledger.now();
    const body = { ...grant, apiVersion: 'authorization-grant.aiwg.io/v3' as const };
    const bytes = Buffer.from(canonicalJson({ schemaVersion: 'aiwg.authorization-approval.v1', grantDigest: payloadDigest(canonicalJson(body)),
      routineKeyId: frozen.routine, workspaceDigest: workspaceTargetsDigest(grant.scope.targets),
      nonce: randomBytes(32).toString('base64'), signedAt }));
    if (dssePae(APPROVAL_PAYLOAD_TYPE, bytes).length > MAX_APPROVAL_PAE_BYTES) throw new Error('APPROVAL_PROOF_TOO_LARGE');
    const checkNow = () => {
      assertSigningNotAborted(options.signal);
      assertCapturePolicyInputs(frozen.inputs);
      if (canonicalJson(draft) !== frozen.draft || strictCaptureContext(ledger)?.digest !== frozen.host
        || grant.expiresAt !== 'until-revoked' && Date.parse(ledger.now()) >= Date.parse(grant.expiresAt)) throw new Error('CAPTURE_INPUT_CHANGED');
    };
    const recheck = async () => {
      checkNow();
      const context = strictCaptureContext(ledger);
      if (!context || context.digest !== frozen.host || canonicalJson(draft) !== frozen.draft) throw new Error('CAPTURE_INPUT_CHANGED');
      const failure = grantDelegationFailure(context.root, grant, grant.keyId, ledger.now(), ledger.now());
      if (failure) throw new Error(failure);
      const { layers } = await loadHitlLayers(ledger.projectDir);
      if (hitlPolicyVersion(layers) !== grant.policyVersion || (await ledger.signerIdentity()).keyid !== frozen.routine
        || strictCaptureContext(ledger)?.digest !== frozen.host || grant.expiresAt !== 'until-revoked' && Date.parse(ledger.now()) >= Date.parse(grant.expiresAt)) throw new Error('CAPTURE_INPUT_CHANGED');
      checkNow();
      return context;
    };
    await options.beforeProof?.();
    const context = await recheck();
    const tuple = context.project.approvals.find(t => t.principal === grant.signer.principal && t.tier === grant.tier && t.delegationIds.includes(grant.delegationRef));
    const provider = context.registry.providers.find(p => p.id === tuple?.providerRef);
    if (!tuple || tuple.mode !== 'independent' || !provider || provider.kind !== 'file' || provider.publicSpkiDer !== tuple.publicSpkiDer) throw new Error('HOST_APPROVAL_TUPLE_REQUIRED');
    assertIssuingRoutineSeparation(context.project, tuple.publicSpkiDer, context.registry.projects);
    checkedAncestors(dirname(provider.path), accountPaths().account.uid);
    const signer = new LedgerSigningKey(parseLedgerPrivateKey(checkedFile(provider.path, accountPaths().account.uid, 16384).toString('utf8')));
    let complete: AuthorizationGrantV3;
    try {
      await recheck();
      const sig = await signVerifiedPae(signer, APPROVAL_PAYLOAD_TYPE, bytes, { keyid: grant.keyId, publicKey: tuple.publicSpkiDer }, { signal: options.signal });
      complete = { ...body, approvalProof: { payloadType: APPROVAL_PAYLOAD_TYPE, payload: bytes.toString('base64'), signatures: [{ keyid: grant.keyId, sig }] } };
    } finally { await signer.dispose(); }
    const current = await recheck();
    assertAuthorizationGrant(complete);
    const failure = hostGrantFailure(current.project, complete, frozen.routine, ledger.now())
      ?? grantDelegationFailure(current.root, complete, frozen.routine, ledger.now(), ledger.now());
    if (failure) throw new Error(failure);
    // The generic writer repeats current host/policy/expiry checks after routine-sign awaits.
    try { return await recordAuthorizationGrant(ledger, complete, {}, recheck, checkNow); }
    catch (error) {
      // Never sign again after the commit point or report a saved approval as absent.
      const committed = await existingNativeGrant(ledger, complete, requestId);
      if (committed) return { ...committed, diagnostic: 'APPROVAL_COMMITTED_CLEANUP_REQUIRED' };
      throw error;
    }
  })();
  inFlight.set(event, { draft: identity, result: operation });
  try { return await operation; } finally { inFlight.delete(event); }
}
