// Closed host-result diagnostics for public trust authoring and inspection.
import { renderHostTrustResult } from './trust-setup-guidance.js';
import { canonicalJson, publicKeyFingerprint, sha256, trustRootSigningBytes,
  type ArtifactTrustRoot, type ArtifactTrustIdentity, type ArtifactTrustRole } from './artifact-trust.js';
import type { HostOutput, HostAuthoringResult, HostReportFact, HostReportSection, HostRawScope } from '../effects/host-registry/schema-types.js';
import { normalizeCustodianLabel } from './custodian-label.js';

export type AuthoringOperation = HostAuthoringResult['kind'];
export function hostResult(operation: HostOutput['operation'], reason: string, exitCode: HostOutput['exitCode'] = 0): HostOutput {
  return { schemaVersion: 'aiwg.host-key-result.v1', operation, status: exitCode ? 'refused' : 'valid', reason, exitCode,
    independentCheck: false, diagnostic: 'No independent check.', localAuthority: false, projectId: null, acceptedRoot: null,
    approvalPolicy: null, adminPolicy: null, rootSha256: null, rootVersion: null, earlierApprovalsPreserved: true,
    reapprovalRequired: [], remediationArgv: [], adoptArgv: [], operatorActionRequired: exitCode !== 0, redacted: false,
    authoring: null, administrativePaths: [], pendingTransaction: null, planDigest: null, attemptId: null, proposal: null };
}
export const escapePublicText = (value: string) => value.replace(/[\u007f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const quote = (value: string) => escapePublicText(JSON.stringify(value));
const words = (values: string[]) => values.map(value => value === '*' ? 'any' : quote(value)).join(', ') || 'none';
const fact = (subject: string, text: string, digest: string | null = null): HostReportFact => ({ subject, text, digest });
function actionWords(category: string): string {
  if (category === 'role.change') return 'approve role changes';
  if (category === 'role.assign') return 'approve role assignment';
  if (category.startsWith('role.tool.')) return `use tool ${quote(category.slice(10))}`;
  if (category.startsWith('role.blast.')) return `limit blast radius to ${quote(category.slice(11))}`;
  return category === '*' ? 'any action' : category.split('.').map(quote).join(' ');
}
const resourceWords = (resource: string) => resource === 'role:*' ? 'any role' : /^role:sha256:[a-f0-9]{64}$/.test(resource)
  ? `role digest ${resource.slice(5)}` : resource === '*' ? 'any resource' : quote(resource);
function identityFact(identity: ArtifactTrustIdentity): HostReportFact {
  return identity.kind === 'public-key'
    ? fact(identity.id, `Public key ${quote(identity.id)}, algorithm ${identity.algorithm}, custodian group ${quote(normalizeCustodianLabel(identity.independenceGroup))}.`, `sha256:${publicKeyFingerprint(identity.publicKey)}`)
    : fact(identity.id, `Sigstore subject ${quote(identity.subjectAlternativeName)}, issuer ${quote(identity.issuer ?? 'unspecified')}, profile ${quote(identity.profile)}, group ${quote(identity.independenceGroup)}.`);
}
function scopeText(role: ArtifactTrustRole): string {
  const scope = role.authorizationScope;
  return `Applies to ${words(role.scope.assetTypes)} in ${words(role.scope.namespaces)} on ${words(role.scope.channels)}.`
    + (scope ? ` Approval tiers ${words(scope.tiers)}, repositories ${words(scope.repos)}, environments ${words(scope.environments)}. Actions: ${scope.categories.map(actionWords).join('; ') || 'none'}. Resources: ${scope.resources.map(resourceWords).join(', ') || 'none'}.` : ' No authorization ceiling.');
}
export function authoringReport(root: ArtifactTrustRoot, operation: AuthoringOperation,
  inputKind: HostAuthoringResult['inputKind'], showScopes: boolean, current?: ArtifactTrustRoot): HostAuthoringResult {
  const body = root.signed, payload = trustRootSigningBytes(root);
  const authorities = body.delegations.flatMap(delegation => delegation.keyIds.flatMap(principal => {
    const identity = body.identities.find(entry => entry.id === principal)!;
    const scope = delegation.authorizationScope;
    if (!scope) return [];
    const roleDigest = scope.resources.find(resource => /^role:sha256:[a-f0-9]{64}$/.test(resource))?.slice(5) ?? null;
    const paths = scope.resources.filter(resource => !resource.startsWith('role:'));
    const abilities = scope.categories.filter(category => !category.startsWith('role.')).map(category => roleDigest
      ? `The approved role may ${category === 'repo.read' ? 'read and search' : category === 'repo.edit' || category === 'docs.edit' ? 'edit' : quote(category)} within ${words(paths)}.`
      : `May approve ${quote(category)} within the listed bounds.`);
    const repo = scope.repos.join(', '), environment = scope.environments.join(', '), expiresAt = delegation.expiresAt ?? body.expiresAt;
    const sentence = `Key ${quote(principal)} may approve ${roleDigest ? 'the role identified below' : 'the listed actions'} in ${quote(repo)} (${quote(environment)}) until ${expiresAt}.`;
    return [{ principal, keyFingerprint: identity.kind === 'public-key' ? `sha256:${publicKeyFingerprint(identity.publicKey)}` : null,
      sentence, roleDigest, roleName: null, abilities, agent: null, repo, environment, expiresAt }];
  }));
  const sections: HostReportSection[] = [
    { kind: 'root-members', facts: [fact('root', `Root version ${body.version}; valid from ${body.issuedAt} until ${body.expiresAt}; threshold ${body.root.threshold}.`),
      ...body.root.keyIds.map(id => { const identity = body.identities.find(entry => entry.id === id)!; const detail = identityFact(identity);
        return { ...detail, text: `${detail.text} Each signer must compare their own public fingerprint before signing.` }; })] },
    { kind: 'identities', facts: body.identities.map(identityFact) },
    { kind: 'ceilings', facts: [fact('root', scopeText(body.root))] },
    { kind: 'delegations', facts: body.delegations.map(entry => fact(entry.id,
      `Parent ${quote(entry.parent)}; members ${words(entry.keyIds)}; threshold ${entry.threshold}; valid from ${entry.notBefore ?? body.issuedAt} until ${entry.expiresAt ?? body.expiresAt}. ${scopeText(entry)}`)) },
    { kind: 'policy', facts: [fact('policy', `Policy ${quote(body.policy.name)}; material digests ${body.policy.requireMaterialDigests ? 'required' : 'not required'}; maximum freeze ${body.policy.maxFreezeSeconds} seconds.`)] },
    { kind: 'exemptions', facts: body.policy.allowPolicyExempt.map((scope, index) => fact(`exemption-${index}`, scopeText({ scope, keyIds: [], threshold: 0 }))) },
    { kind: 'marketplace', facts: body.policy.marketplace ? [fact('marketplace', `Evidence ${body.policy.marketplace.evidenceMode}; legacy migration gate ${body.policy.marketplace.legacySignatureMigrationGate}; recursive dependencies ${body.policy.marketplace.recursiveDependencies}.`)] : [] },
    { kind: 'sigstore', facts: body.sigstoreProfiles.map(profile => fact(profile.id,
      `Trusted-root digest shown; transparency log threshold ${profile.tlogThreshold}; certificate log threshold ${profile.ctlogThreshold}; timestamp threshold ${profile.timestampThreshold}.`, `sha256:${sha256(Buffer.from(canonicalJson(profile.trustedRoot)))}`)) },
    { kind: 'revocations', facts: body.revocations.map((entry, index) => fact(`revocation-${index}`, `Identity ${quote(entry.identityId)}; effective ${entry.effectiveAt}; compromise from ${entry.compromisedFrom ?? entry.effectiveAt} until ${entry.compromisedUntil ?? 'no end'}; reason ${quote(entry.reason)}. ${scopeText({ scope: entry.scope, keyIds: [], threshold: 0 })}`, entry.keyId ?? null)) },
    { kind: 'changes', facts: current ? Object.keys(body).filter(key => canonicalJson(body[key as keyof typeof body]) !== canonicalJson(current.signed[key as keyof typeof body]))
      .map(key => fact(key, `Signed field ${quote(key)} differs from verified base version ${current.signed.version}.`, `sha256:${sha256(Buffer.from(canonicalJson(body[key as keyof typeof body])))}`)) : [] },
  ];
  const rows: Array<[string, ArtifactTrustRole]> = [['root', body.root], ...body.delegations.map(entry => [entry.id, entry] as [string, ArtifactTrustRole])];
  const rawScopes: HostRawScope[] = rows.map(([subject, role]) => ({ subject, ...role.scope,
    tiers: role.authorizationScope?.tiers ?? [], categories: role.authorizationScope?.categories ?? [], repos: role.authorizationScope?.repos ?? [],
    environments: role.authorizationScope?.environments ?? [], resources: role.authorizationScope?.resources ?? [] }));
  return { kind: operation, inputKind, report: { lead: authorities[0]?.sentence ?? 'This trust body contains no authorization delegation.', authorities,
    agentStatement: 'No agent approval is installed by this trust file. Each agent needs its own approval.',
    fingerprintAdvice: inputKind === 'signing-bytes' ? 'Signatures and final trust file fingerprint are unavailable for signing bytes.'
      : 'Check the final file fingerprint through a separately trusted route before accepting it.', sections },
    rawScopes: showScopes ? rawScopes : null, payload: { digest: `sha256:${sha256(payload)}`, byteLength: payload.length },
    finalFingerprint: null, signaturesAvailable: inputKind !== 'signing-bytes', ignoredInvalidSignatures: [], progress: null, createdOutput: null };
}
export function renderTrustResult(result: HostOutput): string {
  const authoring = result.authoring;
  if (!authoring) return renderHostTrustResult(result);
  return [authoring.report.lead, ...authoring.report.authorities.flatMap((authority, index) => [
    ...(index ? [authority.sentence] : []),
    ...(authority.roleDigest ? [`Role digest: ${authority.roleDigest}`] : []), ...authority.abilities]),
    authoring.report.agentStatement, ...(authoring.finalFingerprint ? [`Trust file fingerprint: ${authoring.finalFingerprint}`, authoring.report.fingerprintAdvice] : []),
    `Payload SHA-256: ${authoring.payload.digest}; ${authoring.payload.byteLength} bytes.`, ...(!authoring.finalFingerprint ? [authoring.report.fingerprintAdvice] : []),
    ...(authoring.ignoredInvalidSignatures.length ? [`Ignored invalid historical signatures at envelope indices: ${authoring.ignoredInvalidSignatures.join(', ')}. Legacy quorum verification does not validate these surplus signatures.`] : []),
    ...authoring.report.sections.flatMap(section => section.facts.length ? section.facts.map(item => `${section.kind}: ${item.text}${item.digest ? ` ${item.digest}` : ''}`) : [`${section.kind}: none.`]),
    ...(authoring.rawScopes ? [`Scopes: ${canonicalJson(authoring.rawScopes)}`] : []),
    ...(result.reasonDetail ? [result.reasonDetail] : []),
    'No independent check.', `Next: ${result.remediationArgv.length ? result.remediationArgv.map(quote).join(' ') : result.status === 'expired' ? 'Prepare a new candidate with a later expiry and have it signed again.' : 'Inspect the exact public bytes and obtain signatures from the missing root members.'}`].join('\n');
}
