// Construct one public draft edit while preserving all unrelated signed fields.
import { resolve } from 'node:path';
import { ARTIFACT_TRUST_ROOT_SCHEMA_VERSION, bootstrapTrustRoot, canonicalJson, publicKeyFingerprint,
  type ArtifactTrustRoot, type ArtifactDelegation, type PublicKeyTrustIdentity } from './artifact-trust.js';
import { readPublicFile, utcDate } from './trust-public-io.js';
import { approvalPublicIdentity, readPublicHostContext, PublicHostReadError, type PublicHostContext } from './trust-host-read.mjs';
import { asRoot, DRAFT_TYPE, keyId, publicIdentity, validateAuthoringBody, validateNextBody, type TrustDraft } from './trust-authoring.js';
import { usableAdministrativePaths } from './trust-paired-installer.js';
import { compileAccessRole } from '../roles/compile.js';
import { roleAuthorityScope, type RoleAssignment } from '../roles/bundle.js';
import type { AuthorizationDelegationScope } from './authorization-scope.js';
import { hostActionResource } from '../policy/host-resource.js';
import { normalizeCustodianLabel } from './custodian-label.js';
import { delegationKeyError, delegationKeys } from './trust-delegation-keys.js';

export type AuthoringFlags = Map<string, string[]>;
export function required(flags: AuthoringFlags, name: string): string {
  const value = flags.get(name)?.[0];
  if (!value) throw new Error(`${name} is required`);
  return value;
}
export const optional = (flags: AuthoringFlags, name: string) => flags.get(name)?.[0];
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
function id(value: string): string { if (!idPattern.test(value) || value === 'root') throw new Error('Invalid or reserved ID'); return value; }
function pairs(flags: AuthoringFlags, name: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const input of flags.get(name) ?? []) {
    const split = input.indexOf('=');
    if (split < 1 || split === input.length - 1 || result.has(input.slice(0, split))) throw new Error(`Invalid or duplicate ${name} ID`);
    result.set(id(input.slice(0, split)), input.slice(split + 1));
  }
  return result;
}
function roots(flags: AuthoringFlags, cwd: string): PublicKeyTrustIdentity[] {
  const keys = pairs(flags, '--root-key'), groups = pairs(flags, '--custodian');
  if (!keys.size || keys.size !== groups.size || [...keys.keys()].some(key => !groups.has(key))) throw new Error('--root-key and --custodian require equal ID sets');
  return [...keys].map(([key, file]) => publicIdentity(key, groups.get(key)!, readPublicFile(resolve(cwd, file), 16384)));
}
function threshold(input: string | undefined, fallback?: number): number {
  if (!input && fallback === undefined) throw new Error('--root-threshold is required with multiple root keys');
  const value = input === undefined ? fallback! : Number(input);
  if (!Number.isSafeInteger(value) || value < 1 || input !== undefined && !/^[1-9]\d*$/.test(input)) throw new Error('Invalid root threshold');
  return value;
}
function addIdentity(draft: TrustDraft, identity: PublicKeyTrustIdentity): void {
  const existing = draft.signed.identities.find(item => item.id === identity.id);
  if (existing) {
    if (canonicalJson(existing) !== canonicalJson(identity)) throw new Error('Identity rebinding requires a new ID');
  } else draft.signed.identities.push(identity);
}
function approval(draft: TrustDraft, flags: AuthoringFlags, cwd: string, workspace: string, admin: boolean, selection?: { principal: string; provider: string; context: PublicHostContext }): { identity: PublicKeyTrustIdentity; project: string } {
  const prefix = admin ? '--admin-' : '--';
  const principal = id(selection?.principal ?? optional(flags, `${prefix}principal`) ?? required(flags, '--principal'));
  let selected: ReturnType<typeof approvalPublicIdentity>;
  try {
    selected = approvalPublicIdentity(workspace, principal, admin ? 'administrative' : 'standard',
      selection?.provider ?? optional(flags, `${prefix}approval-ref`), selection?.context);
  } catch (error) {
    if (selection && error instanceof PublicHostReadError && error.code === 'HOST_APPROVAL_PUBLIC_IDENTITY_MISSING') {
      throw delegationKeyError('DELEGATION_KEY_IDENTITY_INVALID');
    }
    throw error;
  }
  const existing = draft.signed.identities.find(item => item.id === principal);
  const identity = publicIdentity(principal, existing?.independenceGroup ?? principal, Buffer.from(selected.publicSpkiDer, 'base64'));
  if (identity.algorithm !== 'ed25519') throw new Error('Approval keys must use Ed25519');
  const asserted = optional(flags, `${prefix}host-key-id`);
  if (asserted && asserted !== keyId(identity)) throw new Error('Public host key assertion mismatch');
  const ringFile = optional(flags, `${prefix}host-keyring-file`);
  if (ringFile) {
    // The public ring is an assertion only; it cannot supply a provider locator.
    const { parsePublicJson } = publicIo;
    const ring = parsePublicJson(readPublicFile(resolve(cwd, ringFile))) as { keys?: Array<{ keyid: string; publicKey: string }> };
    if (!ring.keys?.some(key => key.keyid === keyId(identity) && publicKeyFingerprint(key.publicKey) === publicKeyFingerprint(identity.publicKey))) throw new Error('Public keyring assertion mismatch');
  }
  addIdentity(draft, identity);
  if (!admin) draft.hostKeyId = keyId(identity);
  return { identity, project: selected.project };
}
function approvals(draft: TrustDraft, flags: AuthoringFlags, cwd: string, workspace: string, admin: boolean): { keyIds: string[]; project: string } {
  const selections = delegationKeys(flags, admin);
  if (!selections) {
    const { identity, project } = approval(draft, flags, cwd, workspace, admin);
    return { keyIds: [identity.id], project };
  }
  const prefix = admin ? '--admin-' : '--';
  if (['principal', 'approval-ref', 'host-key-id', 'host-keyring-file'].some(name => flags.has(`${prefix}${name}`))
    || admin && !flags.has('--role-file') && flags.has('--principal')) {
    throw delegationKeyError('DELEGATION_KEY_OPTIONS_CONFLICT');
  }
  const context = readPublicHostContext(workspace, true)!;
  const selected = selections.map(selection => approval(draft, flags, cwd, workspace, admin, { ...selection, context }));
  if (!admin) draft.hostKeyId = keyId(selected[0].identity);
  return { keyIds: selected.map(item => item.identity.id), project: selected[0].project };
}
import * as publicIo from './trust-public-io.js';
function roleDelegation(draft: TrustDraft, flags: AuthoringFlags, cwd: string, workspace: string): ArtifactDelegation {
  const file = resolve(cwd, required(flags, '--role-file'));
  const yaml = new TextDecoder('utf-8', { fatal: true }).decode(readPublicFile(file, 65536));
  const role = compileAccessRole(yaml);
  const assignment: RoleAssignment = { agent: required(flags, '--agent'), repo: required(flags, '--repo'), environment: required(flags, '--environment') as RoleAssignment['environment'] };
  if (!['local', 'development', 'test', 'testnet'].includes(assignment.environment)) throw new Error('Invalid role environment');
  const { keyIds } = approvals(draft, flags, cwd, workspace, false);
  const ref = id(optional(flags, '--delegation-ref') ?? role.name);
  draft.roleInputs = draft.roleInputs.filter(input => input.delegationRef !== ref);
  draft.roleInputs.push({ delegationRef: ref, roleFile: file, roleSha256: role.digest, ...assignment });
  return { id: ref, parent: 'root', keyIds, threshold: 1,
    scope: { assetTypes: ['authorization-grant'], namespaces: [assignment.repo], channels: ['standard'] },
    authorizationScope: roleAuthorityScope(role, assignment), notBefore: draft.signed.issuedAt,
    expiresAt: optional(flags, '--delegation-expires-at') ?? draft.signed.expiresAt };
}
function adminDelegation(draft: TrustDraft, flags: AuthoringFlags, cwd: string, workspace: string): ArtifactDelegation {
  const { keyIds, project } = approvals(draft, flags, cwd, workspace, true);
  const categories = flags.get('--admin-category') ?? ['admin.delegation.write', 'admin.policy.write', 'admin.effect-keys.write'];
  if (categories.some(category => !['admin.delegation.write', 'admin.policy.write', 'admin.effect-keys.write'].includes(category))) throw new Error('Unsupported administrative category');
  const resources = flags.get('--admin-resource');
  if (!resources?.length) throw new Error('--admin-resource is required; use exact control-plane paths or registered logical host resources');
  if (resources.some(resource => !['.aiwg/security/artifact-trust-root.json', '.aiwg/security/artifact-trust-state.json', '.aiwg/aiwg.config'].includes(resource)
    && !categories.some(category => hostActionResource(resource, category)))) throw new Error('Unsupported administrative resource; obtain exact control-plane or registered host resources');
  return { id: id(required(flags, '--admin-delegation-ref')), parent: 'root', keyIds, threshold: 1,
    scope: { assetTypes: ['authorization-grant'], namespaces: [project], channels: ['administrative'] },
    authorizationScope: { tiers: ['administrative'], categories, repos: [project], environments: ['local'], resources },
    notBefore: draft.signed.issuedAt, expiresAt: optional(flags, '--admin-delegation-expires-at') ?? draft.signed.expiresAt };
}
const dimensions = [['asset-type', 'assetTypes'], ['namespace', 'namespaces'], ['channel', 'channels']] as const;
const authorizationDimensions = [['tier', 'tiers'], ['category', 'categories'], ['repo', 'repos'], ['environment', 'environments'], ['resource', 'resources']] as const;
function ceiling(draft: TrustDraft, flags: AuthoringFlags, complete: boolean): void {
  for (const [flag, dimension] of dimensions) {
    const values = flags.get(`--ceiling-${flag}`);
    if (complete && !values) throw new Error(`--ceiling-${flag} is required for a complete ceiling edit`);
    if (values) draft.signed.root.scope[dimension] = values;
  }
  for (const [flag, dimension] of authorizationDimensions) {
    const values = flags.get(`--ceiling-${flag}`);
    if (complete && !values) throw new Error(`--ceiling-${flag} is required for a complete ceiling edit`);
    if (values) (draft.signed.root.authorizationScope![dimension] as string[]) = values;
  }
}
export function initTrustDraft(flags: AuthoringFlags, cwd: string, workspace: string, now: string): TrustDraft {
  const members = roots(flags, cwd);
  const draft: TrustDraft = { mediaType: DRAFT_TYPE, schemaVersion: 'aiwg.artifact-trust-draft.v1', base: null, roleInputs: [], hostKeyId: null, signatures: [],
    signed: { schemaVersion: ARTIFACT_TRUST_ROOT_SCHEMA_VERSION, version: 1,
      issuedAt: optional(flags, '--issued-at') ?? now, expiresAt: required(flags, '--expires-at'),
      identities: members, sigstoreProfiles: [], root: { keyIds: members.map(member => member.id),
        threshold: threshold(optional(flags, '--root-threshold'), members.length === 1 ? 1 : undefined),
        scope: { assetTypes: [], namespaces: [], channels: [] } }, delegations: [], revocations: [],
      policy: { name: 'role-authorization', requireMaterialDigests: false, maxFreezeSeconds: 86400, allowPolicyExempt: [] } } };
  if (flags.has('--role-file')) draft.signed.delegations.push(roleDelegation(draft, flags, cwd, workspace));
  else if (!flags.has('--admin-delegation-ref')) throw new Error('Initial draft requires explicit role or administrative delegation flags');
  if (flags.has('--admin-delegation-ref')) draft.signed.delegations.push(adminDelegation(draft, flags, cwd, workspace));
  for (const [, dimension] of dimensions) draft.signed.root.scope[dimension] = [...new Set(draft.signed.delegations.flatMap(entry => entry.scope[dimension]))];
  draft.signed.root.authorizationScope = Object.fromEntries(authorizationDimensions.map(([, dimension]) => [dimension,
    [...new Set(draft.signed.delegations.flatMap(entry => entry.authorizationScope![dimension]).map(value => dimension === 'resources' && value.startsWith('role:') ? 'role:*' : value))]])) as unknown as AuthorizationDelegationScope;
  ceiling(draft, flags, false);
  validateAuthoringBody(draft.signed);
  return draft;
}
export async function nextTrustDraft(current: ArtifactTrustRoot, bytes: Buffer, flags: AuthoringFlags, cwd: string, workspace: string, now: string, live = false): Promise<TrustDraft> {
  bootstrapTrustRoot(bytes, publicIoDigest(bytes), now);
  const attachableGroups = new Set(current.signed.identities.filter(identity => current.signed.root.keyIds.includes(identity.id)
    && identity.kind === 'public-key' && ['ed25519', 'ecdsa-p256-sha256'].includes(identity.algorithm))
    .map(identity => normalizeCustodianLabel(identity.independenceGroup)));
  if (attachableGroups.size < current.signed.root.threshold) throw new Error('Previous root quorum cannot be completed with supported detached signatures; prepare the transition externally');
  const signed = structuredClone(current.signed);
  signed.version++; signed.issuedAt = optional(flags, '--issued-at') ?? now; signed.expiresAt = required(flags, '--expires-at');
  const draft: TrustDraft = { mediaType: DRAFT_TYPE, schemaVersion: 'aiwg.artifact-trust-draft.v1', signed,
    base: { rootVersion: current.signed.version, rootSha256: publicIoDigest(bytes) }, roleInputs: [], hostKeyId: null, signatures: [] };
  const change = required(flags, '--change');
  if (['add-delegation', 'replace-delegation', 'add-admin-delegation', 'replace-admin-delegation'].includes(change)) {
    const entry = change.includes('admin') ? adminDelegation(draft, flags, cwd, workspace) : roleDelegation(draft, flags, cwd, workspace);
    const index = signed.delegations.findIndex(item => item.id === entry.id);
    if (change.startsWith('add') ? index >= 0 : index < 0) throw new Error('Delegation add/replace precondition failed');
    if (index >= 0) signed.delegations[index] = entry; else signed.delegations.push(entry);
  } else if (change === 'remove-delegation') {
    const ref = required(flags, '--delegation-ref');
    if (!signed.delegations.some(entry => entry.id === ref) || signed.delegations.some(entry => entry.parent === ref)) throw new Error('Delegation must exist and be childless');
    signed.delegations = signed.delegations.filter(entry => entry.id !== ref);
  } else if (change === 'rotate-root-key') {
    const old = required(flags, '--old-root-key-id'), replacements = roots(flags, cwd);
    if (!signed.root.keyIds.includes(old) || replacements.length !== 1 || signed.identities.some(item => item.id === replacements[0].id)) throw new Error('Rotation requires one fresh identity and an existing member');
    addIdentity(draft, replacements[0]);
    signed.root.keyIds = signed.root.keyIds.map(member => member === old ? replacements[0].id : member);
    signed.root.threshold = threshold(optional(flags, '--root-threshold'), signed.root.threshold);
  } else if (change === 'revoke-host-key') {
    const fingerprint = required(flags, '--key-id');
    const identity = signed.identities.find((entry): entry is PublicKeyTrustIdentity => entry.kind === 'public-key' && keyId(entry) === fingerprint);
    if (!identity || signed.root.keyIds.includes(identity.id)) throw new Error('Known non-root host key required; rotate a root member instead');
    const effectiveAt = required(flags, '--effective-at'), compromisedFrom = required(flags, '--compromised-from');
    const until = optional(flags, '--compromised-until'), reason = required(flags, '--reason');
    if (utcDate(compromisedFrom) > utcDate(effectiveAt) || until && (utcDate(until) < utcDate(effectiveAt) || utcDate(until) <= utcDate(compromisedFrom)) || reason.length > 256) throw new Error('Invalid global revocation window or reason');
    signed.revocations.push({ schemaVersion: 'aiwg.effect.key-revocation.v1', identityId: identity.id, keyId: fingerprint,
      effectiveAt, compromisedFrom, ...(until ? { compromisedUntil: until } : {}), reason,
      scope: { assetTypes: ['authorization-grant'], namespaces: ['*'], channels: ['*'] } });
  } else if (change === 'change-root-ceiling') ceiling(draft, flags, true);
  else throw new Error('Unsupported draft change');
  if (live && ['remove-delegation', 'change-root-ceiling'].includes(change)
    && readPublicHostContext(workspace, true)?.project.adminPolicy === 'grant-required') {
    const paths = await usableAdministrativePaths(workspace, asRoot(draft));
    if (paths.length !== 3 || paths.some(path => !path.usable)
      || ['admin.delegation.write', 'admin.policy.write', 'admin.effect-keys.write'].some(category => !paths.some(path => path.category === category))) throw new Error('Every administrative maintenance path must remain usable');
  }
  validateNextBody(current, signed);
  return draft;
}
import { sha256 as publicIoDigest } from './artifact-trust.js';
