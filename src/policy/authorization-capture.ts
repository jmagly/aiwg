// Prepares bounded grants and digest-only human evidence for native MCP confirmation.
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { assertAuthorizationGrant, type AuthorizationGrant } from '../effects/authorization-grant.js';
import { effectSession, openLedger } from '../effects/host.js';
import { payloadDigest } from '../effects/identity.js';
import { recordAuthorizationGrant } from '../effects/authorization-store.js';
import { loadHitlLayers } from './hitl-config.js';
import { prepareAdministrativeGrant } from './authorization-admin-capture.js';
import { prepareBreakGlassGrant, recheckBreakGlassGrant } from './authorization-break-glass-capture.js';
import { notifyBreakGlass } from './break-glass-notifications.js';
import { recordBreakGlassReviewSchedule } from './break-glass-review.js';
import { assertAuthorizationExpiry } from './authorization-expiry.js';
export { authorizationExpiryRefusal } from './authorization-expiry.js';
import { hitlPolicyVersion } from './hitl.js';

export interface GrantProposal {
  categories: string[]; targets: string[]; environments: string[]; resources: string[]; verbs: string[];
  tier?: 'standard' | 'administrative' | 'break-glass'; reason?: string; actionDigest?: string; delegationRef?: string;
  maxImpact: 'low' | 'medium'; expiresAt: string; maxUses?: number;
}
export interface ConfirmationIdentity { id: string; sessionId: string }

export async function prepareAuthorizationGrant(projectDir: string, proposal: GrantProposal, identity: ConfirmationIdentity) {
  const loaded = await loadHitlLayers(projectDir);
  const root = await realpath(projectDir);
  if (root !== loaded.projectDir) throw new Error('Serve the AIWG project root to request a grant');
  const workspaces = new Set([root]);
  for (const layer of loaded.layers) {
    if (isAbsolute(layer.source)) workspaces.add(await realpath(dirname(dirname(layer.source))));
  }
  let grant: unknown = {
    apiVersion: 'authorization-grant.aiwg.io/v1', grantId: `grant-${randomUUID()}`,
    scope: { categories: [...proposal.categories], targets: [...new Set([...proposal.targets, ...[...workspaces].map(path => `workspace:${path}`)])],
      environments: [...proposal.environments], resources: [...proposal.resources], verbs: [...proposal.verbs] },
    constraints: { reversible: true, maxImpact: proposal.maxImpact,
      exclusions: ['secrets', 'destructive', 'production', 'policy-override'], conditions: [],
      ...(proposal.maxUses === undefined ? {} : { maxUses: proposal.maxUses }) },
    grantedBy: { kind: 'human', id: identity.id, issuer: 'aiwg-mcp', authenticationRef: 'pending-elicitation' },
    provenance: { provider: 'mcp', sessionId: identity.sessionId, userTurnDigest: payloadDigest('pending') },
    questionDigest: payloadDigest('pending'), policyVersion: hitlPolicyVersion(loaded.layers),
    createdAt: new Date().toISOString(), expiresAt: proposal.expiresAt, revocation: { state: 'active' },
  };
  const ceilings = proposal.tier && proposal.tier !== 'standard'
    ? loaded.layers.map(l => l.policy?.tiers?.[proposal.tier as 'administrative' | 'break-glass']) : [];
  const lifetime = ceilings.length && ceilings.every(c => c)
    ? Math.min(...ceilings.map(c => c!.maxLifetimeSeconds ?? 14400)) : undefined;
  assertAuthorizationExpiry(proposal.expiresAt, (grant as AuthorizationGrant).createdAt, lifetime);
  // Validate before asking, including prohibited classes and expiry bounds.
  assertAuthorizationGrant(grant);
  if (proposal.tier === 'break-glass') {
    grant = await prepareBreakGlassGrant(projectDir, grant, proposal, loaded.layers);
    assertAuthorizationGrant(grant);
  } else if (proposal.tier === 'administrative') {
    grant = await prepareAdministrativeGrant(projectDir, grant, proposal, loaded.layers);
    assertAuthorizationGrant(grant);
  } else if (proposal.actionDigest || proposal.delegationRef || proposal.categories.some(c => c.startsWith('admin.'))) {
    throw new Error('Administrative scope requires the administrative tier');
  }
  const question = authorizationGrantQuestion(grant);
  grant.questionDigest = payloadDigest(question);
  return { grant, question };
}

/** Keep the decision-critical scope visible in clients that collapse long form messages. */
export function authorizationGrantSummary(grant: AuthorizationGrant) {
  const tier = grant.apiVersion === 'authorization-grant.aiwg.io/v2' ? grant.tier : 'standard';
  const digest = grant.apiVersion === 'authorization-grant.aiwg.io/v2' ? grant.actionDigest : undefined;
  return [
    `Tier: ${tier}. Action: ${grant.scope.categories.join(', ')} (${grant.scope.verbs.join(', ')}).`,
    `${digest ? 'Action' : 'Scope'} digest: ${digest ?? payloadDigest(JSON.stringify(grant.scope))}.`,
    `Expiry: ${grant.expiresAt}. Uses: ${grant.constraints.maxUses ?? 'unlimited'}.`,
  ];
}

export function authorizationGrantQuestion(grant: AuthorizationGrant) {
  const tier = grant.apiVersion === 'authorization-grant.aiwg.io/v2' ? grant.tier : 'standard';
  const list = (values: string[]) => values.map(value => JSON.stringify(value)).join(', ');
  return [
    ...authorizationGrantSummary(grant),
    ...(grant.apiVersion === 'authorization-grant.aiwg.io/v2' ? [`${grant.tier} action digest: ${grant.actionDigest}. Delegation: ${grant.delegationRef}.`,
      ...(grant.tier === 'break-glass' ? [`Emergency reason: ${JSON.stringify(grant.reason)}. Review opens by ${grant.reviewRequiredBy}. Issue and use notify configured channels.`] : [])] : []),
    grant.constraints.maxUses === 1 ? `Allow AIWG to perform this ${tier} action once?`
      : `Allow AIWG to perform these ${tier} actions within the expiry and use limits below?`,
    `Action categories: ${list(grant.scope.categories)}. Allowed verbs: ${list(grant.scope.verbs)}.`,
    `Only these targets (including workspace bindings): ${list(grant.scope.targets)}.`,
    `Only these environments: ${list(grant.scope.environments)}. Resource patterns: ${list(grant.scope.resources)}.`,
    `Actions must be reversible with at most ${grant.constraints.maxImpact} impact.`,
    grant.apiVersion === 'authorization-grant.aiwg.io/v2' && grant.tier === 'break-glass'
      ? 'Emergency authority may bypass policy deny/review blocks for these administrative actions only. Secrets, exfiltration, destructive actions, production and platform prompts remain excluded.'
      : 'Secrets, destructive actions, production and policy overrides are excluded.',
    grant.expiresAt === 'until-revoked' ? 'Duration: until revoked.' : `Expires at ${JSON.stringify(grant.expiresAt)}.`,
    grant.constraints.maxUses === undefined ? 'No use-count limit.' : `At most ${grant.constraints.maxUses} uses.`,
    'Confirm to save this scope as a signed authorization grant, or decline to save nothing.',
  ].join('\n');
}

/** Called only with a successful, explicit native confirmation, never model-supplied evidence. */
export async function recordConfirmedAuthorizationGrant(projectDir: string, grant: AuthorizationGrant, requestId: string, result: unknown) {
  const confirmation = result as { action?: unknown; content?: { confirm?: unknown } } | null;
  if (confirmation?.action !== 'accept' || confirmation.content?.confirm !== 'confirm') throw new Error('Native confirmation required');
  grant.grantedBy.authenticationRef = `mcp-elicitation:${grant.provenance.sessionId}:${requestId}`;
  grant.provenance.nativeEventRef = requestId;
  grant.provenance.userTurnDigest = payloadDigest(JSON.stringify(result));
  assertAuthorizationGrant(grant);
  const expiry = Date.parse(grant.expiresAt);
  if (grant.expiresAt !== 'until-revoked' && (!Number.isFinite(expiry) || Date.now() >= expiry)) {
    if (Number.isFinite(expiry)) assertAuthorizationExpiry(grant.expiresAt, grant.createdAt);
    throw new Error('Grant expired during confirmation');
  }
  const ledger = openLedger(await effectSession(projectDir, 'custom'));
  if (grant.apiVersion === 'authorization-grant.aiwg.io/v2' && grant.tier === 'break-glass') {
    await recheckBreakGlassGrant(projectDir, grant);
    await notifyBreakGlass(ledger, (await loadHitlLayers(projectDir)).layers, 'issue', grant.grantId);
    await recheckBreakGlassGrant(projectDir, grant);
  }
  const recorded = await recordAuthorizationGrant(ledger, grant);
  if (grant.apiVersion === 'authorization-grant.aiwg.io/v2' && grant.tier === 'break-glass') {
    await recordBreakGlassReviewSchedule(ledger, grant, recorded);
  }
  return { status: 'recorded', grantId: grant.grantId,
    ...(grant.apiVersion === 'authorization-grant.aiwg.io/v2' && grant.tier === 'break-glass'
      ? { receipt: { effectId: recorded.effectId, recordHash: recorded.recordHash } } : {}) };
}
