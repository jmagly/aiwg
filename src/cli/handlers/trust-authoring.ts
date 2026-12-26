// Existing verify/trust public authoring routes; private signing stays outside AIWG.
import { trustSetupGuidance, expiredTrustRootGuidance } from '../../security/trust-setup-guidance.js';
import { resolve, isAbsolute } from 'node:path';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { projectControlPath } from '../../config/project-artifacts-runtime.mjs';
import { ARTIFACT_TRUST_ROOT_MEDIA_TYPE, bootstrapTrustRoot, canonicalJson, parseTrustState, sha256,
  trustRootSigningBytes, verifyRootTransition, type ArtifactTrustRoot } from '../../security/artifact-trust.js';
import { parsePublicJson, publishPublicFile, readPublicFile, utcDate, PUBLIC_LIMIT } from '../../security/trust-public-io.js';
import { asRoot, DRAFT_TYPE, parseDraft, parsePublicTrustRoot, signatureProgress, inspectionProgress, ignoredInvalidSignatures, validateAuthoringBody, validateNextBody, validateSignatureEncoding,
  type TrustDraft } from '../../security/trust-authoring.js';
import { initTrustDraft, nextTrustDraft, optional, required, type AuthoringFlags } from '../../security/trust-authoring-edits.js';
import { delegationKeyFlags, delegationKeyError, delegationKeys } from '../../security/trust-delegation-keys.js';
import { authoringReport, hostResult, renderTrustResult, type AuthoringOperation } from '../../security/trust-authoring-report.js';
import { verificationHostContext, publicWorkerChannel } from '../../security/trust-host-read.mjs';
import { validateShape } from '../../effects/host-registry/schema.mjs';
import { compileAccessRole } from '../../roles/compile.js';
import type { HandlerContext, HandlerResult } from './types.js';

const repeated = new Set([...delegationKeyFlags, '--root-key', '--custodian', '--admin-category', '--admin-resource', '--ceiling-asset-type',
  '--ceiling-namespace', '--ceiling-channel', '--ceiling-tier', '--ceiling-category', '--ceiling-repo', '--ceiling-environment', '--ceiling-resource']);
const boolean = new Set(['--json', '--dry-run', '--show-scopes']);
const common = ['--workspace', '--current', '--state', '--json', '--dry-run'];
const role = ['--principal', '--delegation-key', '--role-file', '--agent', '--repo', '--environment', '--delegation-ref', '--delegation-expires-at', '--host-key-id', '--host-keyring-file', '--approval-ref'];
const admin = ['--admin-delegation-ref', '--admin-delegation-key', '--admin-principal', '--admin-host-key-id', '--admin-host-keyring-file', '--admin-approval-ref', '--admin-delegation-expires-at', '--admin-category', '--admin-resource'];
const edit = ['--out', '--root-key', '--custodian', '--root-threshold', '--issued-at', '--expires-at', ...role, ...admin, ...repeated].filter(flag => !['--root-key', '--custodian'].includes(flag));
export const authoringOptions: Record<AuthoringOperation, string[]> = {
  'draft-init': [...common.filter(flag => !['--current', '--state'].includes(flag)), ...edit, '--root-key', '--custodian'],
  'draft-next': [...common, ...edit, '--root-key', '--custodian', '--change', '--old-root-key-id', '--key-id', '--effective-at', '--compromised-from', '--compromised-until', '--reason'],
  'export-signing-bytes': [...common, '--draft', '--out'],
  'attach-signature': [...common, '--draft', '--out', '--identity-id', '--signature-file', '--signature-encoding', '--payload-sha256'],
  'inspect-file': [...common.filter(flag => flag !== '--dry-run'), '--file', '--show-scopes', '--role-file'],
  'inspect-bytes': [...common.filter(flag => flag !== '--dry-run'), '--signing-bytes', '--show-scopes'],
};
function parseFlags(args: string[], operation: AuthoringOperation): AuthoringFlags {
  const flags: AuthoringFlags = new Map();
  for (let index = 0; index < args.length; index++) {
    const at = args[index].indexOf('='), name = at < 0 ? args[index] : args[index].slice(0, at);
    if (!authoringOptions[operation].includes(name) || flags.has(name) && !repeated.has(name)) throw new Error('Unknown or duplicate trust option');
    const value = boolean.has(name) ? 'true' : at >= 0 ? args[index].slice(at + 1) : args[++index];
    if (delegationKeyFlags.includes(name) && (!value || at < 0 && value.startsWith('--') || !value.trim())) throw delegationKeyError('DELEGATION_KEYS_EMPTY');
    if (!value || at < 0 && !boolean.has(name) && value.startsWith('--') || boolean.has(name) && at >= 0
      || /[\u0000-\u001f\u007f]/.test(value)) throw delegationKeyFlags.includes(name)
      ? delegationKeyError('DELEGATION_KEY_IDENTITY_INVALID') : new Error('Invalid or missing trust option value');
    const values = [...flags.get(name) ?? [], value];
    flags.set(name, repeated.has(name) && !['--root-key', '--custodian', ...delegationKeyFlags].includes(name) ? [...new Set(values)] : values);
  }
  for (const admin of [false, true]) delegationKeys(flags, admin);
  if (flags.has('--delegation-key') && !flags.has('--role-file')
    || flags.has('--admin-delegation-key') && !flags.has('--admin-delegation-ref')) throw delegationKeyError('DELEGATION_KEY_OPTIONS_CONFLICT');
  if (flags.has('--workspace') && (flags.has('--current') || flags.has('--state')) || flags.has('--current') !== flags.has('--state')) throw new Error('Choose --workspace or both --current and --state');
  if (flags.has('--workspace') && !isAbsolute(optional(flags, '--workspace')!)) throw new Error('--workspace must be absolute');
  if (optional(flags, '--out') === '-') throw new Error('--out requires an exclusive file destination');
  const threshold = optional(flags, '--root-threshold');
  if (threshold && (!/^[1-9]\d*$/.test(threshold) || !Number.isSafeInteger(Number(threshold)))) throw new Error('Invalid root threshold');
  for (const [name, values] of flags) if (name.endsWith('-at') || ['--compromised-from', '--compromised-until'].includes(name)) utcDate(values[0]);
  if (operation === 'draft-next') {
    const kinds: Record<string, string[]> = {
      'add-delegation': role, 'replace-delegation': role, 'remove-delegation': ['--delegation-ref'],
      'rotate-root-key': ['--old-root-key-id', '--root-key', '--custodian', '--root-threshold'],
      'revoke-host-key': ['--key-id', '--effective-at', '--compromised-from', '--compromised-until', '--reason'],
      'add-admin-delegation': [...admin, '--principal'], 'replace-admin-delegation': [...admin, '--principal'],
      'change-root-ceiling': [...repeated].filter(name => name.startsWith('--ceiling-')),
    };
    const selected = kinds[required(flags, '--change')];
    const valid = [...common, '--out', '--change', '--issued-at', '--expires-at', ...selected ?? []];
    if (!selected || [...flags.keys()].some(name => !valid.includes(name))) throw new Error('Incompatible draft change options');
  }
  return flags;
}
function sameFile(a: string, b: string): boolean {
  if (resolve(a) === resolve(b)) return true;
  try { const x = statSync(a), y = statSync(b); return x.dev === y.dev && x.ino === y.ino; } catch { return false; }
}
function assertStaging(file: string, workspace: string): void {
  const security = projectControlPath(workspace, 'security');
  const parent = realpathSync(resolve(file, '..'));
  let actualSecurity = resolve(security);
  if (existsSync(security)) actualSecurity = realpathSync(security);
  if (parent === actualSecurity || parent.startsWith(`${actualSecurity}/`)) throw new Error('Stage public output outside live trust and archive directories');
}
function baseRoot(flags: AuthoringFlags, cwd: string, needed: boolean): { root: ArtifactTrustRoot; bytes: Buffer; live: boolean } | undefined {
  if (!needed && !flags.has('--current') && !flags.has('--workspace')) return undefined;
  const workspace = optional(flags, '--workspace') ?? cwd;
  const rootFile = resolve(cwd, optional(flags, '--current') ?? projectControlPath(workspace, 'security/artifact-trust-root.json'));
  const stateFile = resolve(cwd, optional(flags, '--state') ?? projectControlPath(workspace, 'security/artifact-trust-state.json'));
  const bytes = readPublicFile(rootFile), state = parseTrustState(readPublicFile(stateFile));
  const root = parsePublicTrustRoot(bytes);
  bootstrapTrustRoot(bytes, sha256(bytes));
  if (state.rootSha256 !== sha256(bytes) || state.rootVersion !== root.signed.version || Date.parse(state.trustedTime) > Date.now()) throw new Error('Base trust pair mismatch or clock rollback');
  const live = sameFile(rootFile, projectControlPath(workspace, 'security/artifact-trust-root.json'))
    || sameFile(stateFile, projectControlPath(workspace, 'security/artifact-trust-state.json'));
  if (live) verificationHostContext(workspace, rootFile, stateFile, bytes, state, true);
  return { root, bytes, live };
}
function checkedDraft(flags: AuthoringFlags, cwd: string): { draft: TrustDraft; current?: ArtifactTrustRoot } {
  const draft = parseDraft(readPublicFile(resolve(cwd, required(flags, '--draft'))));
  const base = baseRoot(flags, cwd, draft.base !== null);
  if (draft.base && (!base || sha256(base.bytes) !== draft.base.rootSha256 || base.root.signed.version !== draft.base.rootVersion)) throw new Error('Draft base differs from current root');
  if (base && draft.base) validateNextBody(base.root, draft.signed);
  for (const input of draft.roleInputs) {
    const bytes = readPublicFile(input.roleFile, 65536);
    if (`sha256:${sha256(bytes)}` !== input.roleSha256) throw new Error('Role YAML changed; prepare a new draft and signatures');
  }
  signatureProgress(asRoot(draft), base?.root);
  return { draft, current: base?.root };
}
export function trustAuthoringUsage(): string {
  const suggestion = new Date(Date.now() + 90 * 86400_000).toISOString();
  return ['aiwg verify trust draft init --out FILE --root-key ID=PUBLIC_FILE --custodian ID=NAME',
    '  --principal ID --role-file YAML --agent ID --repo OWNER/REPO --environment ENV --expires-at UTC',
    '  Replace --principal/--approval-ref with repeated --delegation-key ID=PROVIDER for several role keys.',
    '  Use repeated --admin-delegation-key ID=PROVIDER instead of --admin-principal/--admin-approval-ref for administrative keys.',
    'aiwg verify trust draft next --current FILE --state FILE --out FILE --change KIND --expires-at UTC',
    '  KIND: add-delegation, replace-delegation, remove-delegation, rotate-root-key, revoke-host-key,',
    '        add-admin-delegation, replace-admin-delegation, change-root-ceiling',
    'aiwg verify trust export-signing-bytes --draft FILE --out FILE [--current FILE --state FILE]',
    'aiwg verify trust attach-signature --draft FILE --identity-id ID --signature-file FILE',
    '  --signature-encoding ed25519-raw|p256-der --payload-sha256 HEX --out FILE',
    'aiwg verify trust inspect --file FILE | --signing-bytes FILE [--show-scopes] [--json]',
    'Public outputs are exclusive 0600 files. Root private keys remain external.',
    `Choose an explicit expiry; 90-day suggestion: --expires-at ${suggestion}`,
    ...Object.entries(authoringOptions).map(([operation, flags]) => `${({ 'draft-init': 'draft init', 'draft-next': 'draft next', 'inspect-file': 'inspect --file', 'inspect-bytes': 'inspect --signing-bytes' } as Record<string, string>)[operation] ?? operation} options: ${[...new Set(flags)].join(' ')}`),
    'Draft commands prepare public trust files; export writes bytes to sign externally; attach checks signatures and finalizes when complete; inspect explains public authority.',
    'No independent check.'].join('\n');
}
export async function trustAuthoringCommand(ctx: HandlerContext): Promise<HandlerResult | undefined> {
  const action = ctx.args[1];
  if (!['draft', 'export-signing-bytes', 'attach-signature', 'inspect'].includes(action)) return undefined;
  const operation = (action === 'draft' ? `draft-${ctx.args[2]}` : action === 'inspect'
    ? ctx.args.some(arg => arg === '--signing-bytes' || arg.startsWith('--signing-bytes=')) ? 'inspect-bytes' : 'inspect-file' : action) as AuthoringOperation;
  let result = hostResult(Object.hasOwn(authoringOptions, operation) ? operation : 'draft-init', 'INVALID_AUTHORING_INPUT', 2);
  let failure: string | undefined;
  let workspace = ctx.cwd;
  try {
    if (!Object.hasOwn(authoringOptions, operation)) throw new Error('Expected draft init or next');
    const flags = parseFlags(ctx.args.slice(action === 'draft' ? 3 : 2), operation);
    if (ctx.dryRun) flags.set('--dry-run', ['true']);
    workspace = optional(flags, '--workspace') ?? ctx.cwd;
    let root: ArtifactTrustRoot, current: ArtifactTrustRoot | undefined, draft: TrustDraft | undefined;
    let inputKind: 'flags' | 'draft' | 'root' | 'signing-bytes' = 'flags';
    let finalBytes: Buffer | undefined;
    if (operation === 'draft-init') draft = initTrustDraft(flags, ctx.cwd, workspace, new Date().toISOString());
    else if (operation === 'draft-next') {
      const base = baseRoot(flags, ctx.cwd, true)!; current = base.root;
      draft = await nextTrustDraft(current, base.bytes, flags, ctx.cwd, workspace, new Date().toISOString(), base.live); inputKind = 'root';
    } else if (operation === 'inspect-bytes') {
      const bytes = readPublicFile(resolve(ctx.cwd, required(flags, '--signing-bytes')));
      root = { mediaType: ARTIFACT_TRUST_ROOT_MEDIA_TYPE, signed: parsePublicJson(bytes) as ArtifactTrustRoot['signed'], signatures: [] };
      validateAuthoringBody(root.signed);
      if (!trustRootSigningBytes(root).equals(bytes)) throw new Error('Signing bytes must be exact canonical signed-body UTF-8 without LF');
      inputKind = 'signing-bytes';
    } else if (operation === 'inspect-file') {
      const bytes = readPublicFile(resolve(ctx.cwd, required(flags, '--file')));
      const value = parsePublicJson(bytes) as { mediaType?: string };
      if (value.mediaType === DRAFT_TYPE) { draft = parseDraft(bytes); inputKind = 'draft'; }
      else { root = parsePublicTrustRoot(bytes); inputKind = 'root'; finalBytes = bytes; }
      const base = baseRoot(flags, ctx.cwd, false); current = base?.root;
      if (draft?.base && base && sha256(base.bytes) !== draft.base.rootSha256) throw new Error('Inspection base mismatch');
    } else {
      ({ draft, current } = checkedDraft(flags, ctx.cwd)); inputKind = 'draft';
      if (operation === 'attach-signature') {
        if (required(flags, '--payload-sha256') !== sha256(trustRootSigningBytes(asRoot(draft)))) throw new Error('Stale payload digest; sign the exact exported bytes');
        const identityId = required(flags, '--identity-id');
        const identity = [...draft.signed.identities, ...current?.signed.identities ?? []].find(entry => entry.id === identityId);
        if (!identity || identity.kind !== 'public-key') throw new Error('Unknown public root signer');
        const signature = readPublicFile(resolve(ctx.cwd, required(flags, '--signature-file')), 1024);
        validateSignatureEncoding(identity, signature, required(flags, '--signature-encoding'));
        draft.signatures.push({ identityId, sig: signature.toString('base64') });
      }
    }
    root = draft ? asRoot(draft) : root!;
    const progress = inputKind === 'signing-bytes' ? null : operation === 'inspect-file' && !draft
      ? inspectionProgress(root, current) : signatureProgress(root, current);
    const complete = !!progress?.newQuorum?.satisfied && !progress.missingPossession.length && (!progress.oldQuorum || progress.oldQuorum.satisfied);
    if (operation === 'attach-signature' && complete) {
      finalBytes = Buffer.from(`${canonicalJson(root)}\n`);
      if (current) {
        const base = baseRoot(flags, ctx.cwd, true)!;
        const state = parseTrustState(readPublicFile(resolve(ctx.cwd, optional(flags, '--state') ?? projectControlPath(workspace, 'security/artifact-trust-state.json'))));
        verifyRootTransition(base.bytes, finalBytes, state);
      } else bootstrapTrustRoot(finalBytes, sha256(finalBytes));
    }
    const expired = Date.now() >= utcDate(root.signed.expiresAt) || Date.now() < utcDate(root.signed.issuedAt);
    if (expired && !operation.startsWith('inspect')) throw new Error('Root is outside its validity window');
    result = hostResult(operation, inputKind === 'signing-bytes' ? 'SIGNING_BODY_VALID' : complete ? 'SIGNATURES_COMPLETE' : 'SIGNATURES_REQUIRED', expired ? 1 : 0);
    result.status = expired ? 'expired' : operation.startsWith('draft') || operation === 'export-signing-bytes' || operation === 'attach-signature' && !complete ? 'draft' : 'valid';
    result.rootVersion = root.signed.version;
    result.authoring = authoringReport(root, operation, inputKind, flags.has('--show-scopes'), current);
    if (operation === 'draft-init' && !flags.has('--root-threshold')) result.authoring.report.sections[0].facts[0].text += ' Using threshold 1 (one root key).';
    if (operation === 'inspect-file' && flags.has('--role-file')) {
      const role = compileAccessRole(new TextDecoder('utf-8', { fatal: true }).decode(readPublicFile(resolve(ctx.cwd, required(flags, '--role-file')), 65536)));
      const matching = result.authoring.report.authorities.filter(authority => authority.roleDigest === role.digest);
      if (!matching.length) throw new Error('Display YAML does not match any literal delegated role digest');
      for (const authority of matching) {
        authority.roleName = role.name;
        authority.sentence = authority.sentence.replace('the role identified below', `role ${JSON.stringify(role.name)}`);
      }
      result.authoring.report.lead = result.authoring.report.authorities[0].sentence;
    }
    if (operation === 'inspect-file' && !draft) result.authoring.ignoredInvalidSignatures = ignoredInvalidSignatures(root, current);
    result.authoring.progress = progress;
    let publication: { file: string; bytes: Buffer } | undefined;
    if (!operation.startsWith('inspect')) {
      const out = resolve(ctx.cwd, required(flags, '--out')); assertStaging(out, workspace);
      const kind = operation === 'export-signing-bytes' ? 'signing-bytes' : finalBytes ? 'root' : 'draft';
      const bytes = kind === 'signing-bytes' ? trustRootSigningBytes(root) : finalBytes ?? Buffer.from(`${canonicalJson(draft)}\n`);
      if (bytes.length > PUBLIC_LIMIT) throw new Error('Public output exceeds the safety limit');
      if (!flags.has('--dry-run')) {
        result.authoring.createdOutput = { kind, operatorPath: out, digest: `sha256:${sha256(bytes)}`, byteLength: bytes.length };
        publication = { file: out, bytes };
      }
      result.remediationArgv = ['aiwg', 'verify', 'trust', 'inspect', kind === 'signing-bytes' ? '--signing-bytes' : '--file', out, '--json'];
      if (kind !== 'signing-bytes' && draft?.base) result.remediationArgv.push(...flags.has('--current')
        ? ['--current', resolve(ctx.cwd, required(flags, '--current')), '--state', resolve(ctx.cwd, required(flags, '--state'))]
        : ['--workspace', workspace]);
    }
    if (finalBytes) { result.rootSha256 = sha256(finalBytes); result.authoring.finalFingerprint = `sha256:${sha256(finalBytes)}`; }
    if (operation === 'inspect-file' && expired) {
      const { readPublicHostContext } = await import('../../security/trust-host-read.mjs');
      let accepted: string | undefined;
      if (!publicWorkerChannel()) { try { accepted = readPublicHostContext(workspace)?.project.acceptedRoot?.rootSha256; } catch { /* Status diagnoses host metadata. */ } }
      Object.assign(result, expiredTrustRootGuidance(!accepted ? 'initial' : finalBytes && accepted === sha256(finalBytes) ? 'accepted' : 'candidate'));
    }
    if (operation === 'inspect-file' && finalBytes && complete && !current && !expired) {
      const { readPublicHostContext } = await import('../../security/trust-host-read.mjs');
      // Public inspection remains usable when local acceptance metadata needs repair.
      let context: ReturnType<typeof readPublicHostContext> = null;
      if (!publicWorkerChannel()) { try { context = readPublicHostContext(workspace); } catch { /* Status diagnoses the host prerequisite. */ } }
      result.remediationArgv = context && !context.project.acceptedRoot
        ? ['aiwg', 'verify', 'trust', 'bootstrap', '--workspace', resolve(workspace), '--root', resolve(ctx.cwd, required(flags, '--file')), '--fingerprint', 'REPLACE_WITH_SEPARATELY_CHECKED_SHA256', '--expected-registry-digest', context.digest, '--interactive', '--dry-run']
        : ['aiwg', 'effect', 'keys', 'status', '--workspace', resolve(workspace)];
    }
    if (result.remediationArgv.includes('bootstrap')) result.reasonDetail = 'Bootstrap will ask for first-enrollment acknowledgements because no accepted administrative authority exists yet.';
    if (publicWorkerChannel()) {
      result.redacted = true; result.remediationArgv = [];
      if (result.authoring.createdOutput) result.authoring.createdOutput.operatorPath = null;
    }
    validateShape('output', result);
    if (Buffer.byteLength(JSON.stringify(result)) > PUBLIC_LIMIT) throw new Error('Public report exceeds the safety limit');
    if (publication) publishPublicFile(publication.file, publication.bytes);
  } catch (error) {
    failure = error instanceof Error ? error.message : 'Invalid public input';
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{0,127}$/.test(error.code) ? error.code : 'INVALID_AUTHORING_INPUT';
    const exit = error instanceof Error && 'exitCode' in error && [2, 3, 5, 6, 7].includes(Number(error.exitCode)) ? Number(error.exitCode) as 2 | 3 | 5 | 6 | 7 : 2;
    result = hostResult(result.operation, code, exit);
    if (publicWorkerChannel()) { result.redacted = true; failure = undefined; }
    trustSetupGuidance(result, workspace);
    if (result.reasonDetail) failure = undefined;
  }
  const json = ctx.args.includes('--json');
  return { exitCode: result.exitCode, message: json ? JSON.stringify(result, null, 2) : [failure, renderTrustResult(result)].filter(Boolean).join('\n'), rawOutput: json };
}
