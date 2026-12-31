import { signingPlatformRefusal } from './platform-qualification.mjs';
import { assertProcessSignerTool } from '../process-signer-tool.js';
import { assertNativeTool } from './native-tool.js';
import { rebindArgv } from './rebind-remediation.js';
import { explainRegistryError } from './errors.mjs';
import { selectedProvider } from './selection.js';
import { sourceResultReason } from '../key-source-errors.js';
import { readDiagnosticRegistry } from './public-view.js';
import { objectDigest } from './operation.js';
import { policyRenewalArgv } from './remediation.js';
import { acceptedPolicyLayers } from './administrative.js';
import { optionalPublic, publicRing } from './inventory.js';
import { projectControlPath } from '../../config/project-artifacts.js';
// Bounded host status reads never open credentials, publish files or recover a pending journal.
import { join, resolve } from 'node:path';
import { accountPaths, checkedAncestors, checkedFile, digest } from './files.mjs';
import { parseProtectedJson } from './json.mjs';
import { validateRegistry, validateShape } from './schema.mjs';
import { readPublicHostContext, publicWorkerChannel } from '../../security/trust-host-read.mjs';
import { readHostGrantContext } from './grant-policy.js';
import { administrativeReadiness } from './administrative.js';
import { hostResult } from '../../security/trust-authoring-report.js';
import { adoptionArgv } from './inventory.js';
import { effectSession } from '../host.js';
import type { HostOutput, HostJournal } from './schema-types.js';
export function registryErrorCode(error: unknown): HostOutput['exitCode'] {
  if (error && typeof error === 'object' && 'exitCode' in error && [1, 2, 5, 6].includes(Number(error.exitCode))) return Number(error.exitCode) as HostOutput['exitCode'];
  const message = error instanceof Error ? error.message : '';
  if (/CONFLICT|CHANGED|STALE|PENDING/.test(message)) return 5;
  if (/EXPIRED|UNAVAILABLE|TIMEOUT|outside.*validity|expired/.test(message)) return 1;
  if (/not implemented/i.test(message)) return 2;
  if (/REQUIRED|NOT_ENROLLED|NOT_IMPLEMENTED|UNSUPPORTED|Supply|Missing|Unexpected|Duplicate|Unknown|Expected|flag|--/.test(message)) return 2;
  return 6;
}
export function pendingResult(journal: HostJournal, workspace?: string): HostOutput {
  const result = hostResult('status', 'HOST_TRANSACTION_PENDING', 5); result.status = 'pending';
  const redacted = publicWorkerChannel();
  result.redacted = redacted; result.projectId = journal.projectId;
  const detached = journal.authorization.method === 'detached-human';
  const foreground = ['aiwg', 'effect', 'keys', 'enroll', ...(workspace ? ['--workspace', workspace] : []),
    '--retry', '--transaction-id', journal.id, '--interactive'];
  const resumeArgv = redacted ? [] : detached
    ? ['aiwg', 'effect', 'keys', 'adopt', '--apply-plan', 'PLAN', '--approval', 'SIGNATURE', '--retry']
    : foreground;
  if (detached && !redacted) {
    result.reasonDetail = 'Retry with the original plan and signature. If approval expired or was revoked before commit, '
      + `restore in a terminal with aiwg effect keys enroll --retry --transaction-id ${journal.id} --interactive --restore-previous`;
  }
  result.pendingTransaction = { id: journal.id, projectId: journal.projectId, resumeArgv };
  result.remediationArgv = resumeArgv;
  return result;
}
export async function registryStatus(workspace: string): Promise<HostOutput> {
  const result = hostResult('status', 'HOST_PROJECT_NOT_ENROLLED', 2); result.status = 'not-enrolled'; result.registryState = 'not-enrolled';
  result.redacted = publicWorkerChannel();
  if (result.redacted) { result.reason = 'OPERATOR_ACTION_REQUIRED'; return result; }
  try {
    const refusal = signingPlatformRefusal();
    if (refusal) { result.reason = refusal.code; result.reasonDetail = refusal.message; return result; }
    const paths = accountPaths();
    let journal: HostJournal | null = null;
    try {
      checkedAncestors(paths.security, paths.account.uid, paths.security);
      journal = validateShape<HostJournal>('journal', parseProtectedJson(checkedFile(paths.journal, paths.account.uid)));
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (journal) {
      const snapshot = join(paths.security, 'transactions', journal.id, 'registry-after.json');
      const bytes = checkedFile(snapshot, paths.account.uid);
      if (digest(bytes) !== journal.registryAfter) throw new Error('HOST_TRANSACTION_SNAPSHOT_INVALID');
      const registry = validateRegistry(parseProtectedJson(bytes));
      const owner = registry.projects.find(p => p.id === journal!.projectId);
      return pendingResult(journal, owner?.workspace.path);
    }
    const diagnostic = readDiagnosticRegistry();
    result.registryDigest = diagnostic?.digest ?? null;
    for (const tombstone of diagnostic?.registry.tombstones.filter(t => t.kind === 'project') ?? []) {
      const bytes = checkedFile(join(paths.security, 'retired', `${tombstone.recordDigest.slice(7)}.json`), paths.account.uid);
      const record = parseProtectedJson(bytes) as import('./schema-types.js').HostProject;
      if (objectDigest(record) !== tombstone.recordDigest) throw new Error('HOST_RETIRED_RECORD_INVALID');
      if (record.workspace.path === resolve(workspace)) {
        result.registryState = 'retired'; result.reason = 'HOST_PROJECT_RETIRED'; result.projectId = tombstone.id;
        result.reasonDetail = 'This project is retired. Its tombstone and retained authority history remain permanent.';
        result.remediationArgv = ['aiwg', 'effect', 'keys', 'inspect', '--workspace', resolve(workspace), '--format', 'json']; return result;
      }
    }
    const context = readPublicHostContext(workspace);
    if (!context) {
      const rebind = rebindArgv(await effectSession(workspace, 'custom'));
      if (rebind) { result.reason = 'HOST_PROJECT_REBIND_REQUIRED'; result.registryState = 'repair-needed'; result.remediationArgv = rebind; return result; }
      const guidance = await adoptionArgv(await effectSession(workspace, 'custom'));
      result.adoptArgv = guidance.argv; result.remediationArgv = guidance.argv;
      if (guidance.kind === 'policy-refused') result.reasonDetail = guidance.detail;
      const session = await effectSession(workspace, 'custom');
      result.registryState = guidance.kind === 'policy-refused' || session.config.keyProvider || optionalPublic(projectControlPath(workspace, 'effects/custom/keyring.json')) ? 'needs-adopt' : 'not-enrolled';
      result.reason = result.registryState === 'needs-adopt' ? 'HOST_ADOPTION_REQUIRED' : 'HOST_PROJECT_NOT_ENROLLED'; return result;
    }
    const { project } = context;
    for (const tool of context.registry.tools) {
      const providers = context.registry.providers.filter(p => 'toolRef' in p && p.toolRef === tool.id);
      const modules = context.registry.providers.filter(p => p.kind === 'hardware' && p.moduleRef === tool.id);
      const inputs = context.registry.credentialInputs.filter(i => i.kind === 'native' && i.toolRef === tool.id);
      if (modules.length) assertProcessSignerTool(tool, '/', false);
      if (providers.some(p => p.kind === 'plugin' || p.kind === 'hardware')) assertProcessSignerTool(tool);
      if (inputs.length || providers.some(p => p.kind === 'keychain')) assertNativeTool(tool);
    }
    result.registryState = 'enrolled';
    Object.assign(result, { projectId: project.id, acceptedRoot: project.acceptedRoot, approvalPolicy: project.approvalPolicy, adminPolicy: project.adminPolicy });
    const rebind = rebindArgv(await effectSession(workspace, 'custom'));
    try { await selectedProvider(await effectSession(workspace, 'custom'), true); } catch (error) {
      if (/HOST_SELECTOR_REBIND_REQUIRED/.test((error as Error).message) && rebind) { result.reason = 'HOST_SELECTOR_REBIND_REQUIRED'; result.registryState = 'repair-needed'; result.remediationArgv = rebind; return result; }
      if (!/HOST_POLICY|HOST_ROOT|SUBSYSTEM_NOT_ENROLLED/.test((error as Error).message)) throw error;
    }
    const layers = await acceptedPolicyLayers(project);
    if (layers.some(l => l.policy && (Date.now() >= Date.parse(l.policy.expiresAt) || Date.now() - Date.parse(l.policy.reviewedAt) >= l.policy.maxAgeSeconds * 1000))) {
      result.status = 'expired'; result.exitCode = 1; result.reason = 'HOST_POLICY_REVIEW_REQUIRED';
      result.remediationArgv = policyRenewalArgv(project, layers); return result;
    }
    if (project.acceptedRoot) {
      const accepted = readHostGrantContext(workspace, new Date().toISOString());
      result.administrativePaths = await administrativeReadiness(workspace, accepted.root, project, context.registry);
    }
    Object.assign(result, { projectId: project.id, acceptedRoot: project.acceptedRoot, approvalPolicy: project.approvalPolicy, adminPolicy: project.adminPolicy,
      rootSha256: project.acceptedRoot?.rootSha256 ?? null, rootVersion: project.acceptedRoot?.version ?? null, localAuthority: !!project.acceptedRoot,
      status: project.acceptedRoot ? 'ready' : 'no-root', operatorActionRequired: !project.acceptedRoot, exitCode: project.acceptedRoot ? 0 : 2, reason: project.acceptedRoot ? 'HOST_PROJECT_ENROLLED' : 'HOST_PROJECT_ENROLLED_NO_ROOT' });
    if (result.administrativePaths.some(path => !path.usable)) { result.exitCode = 2; result.operatorActionRequired = true; result.reason = 'ADMINISTRATIVE_PATH_UNUSABLE'; }
    const rootBytes = project.acceptedRoot ? optionalPublic(projectControlPath(workspace, 'security/artifact-trust-root.json')) : null;
    if (rootBytes) {
      const root = JSON.parse(rootBytes.toString()) as { signed: { expiresAt: string; delegations: Array<{ id: string; expiresAt?: string }> } };
      const deadlines = [{ id: 'root', expiresAt: root.signed.expiresAt }, ...root.signed.delegations].filter(d => d.expiresAt && Date.parse(d.expiresAt) - Date.now() < 7 * 86400000);
      if (deadlines.length) result.reasonDetail = `Renew authority before its deadline: ${deadlines.map(d => `${d.id} ${d.expiresAt}`).join(', ')}. Use the public draft-next command, external signatures and a gated trust update.`;
    }
    result.remediationArgv = ['aiwg', 'verify', 'trust', 'status', '--workspace', resolve(workspace), '--json'];
    const provider = context.registry.providers.find(p => p.id === project.routine.custom?.providerRef);
    if (project.acceptedRoot && provider && !publicRing(await effectSession(workspace, 'custom'))) {
      result.status = 'partial'; result.exitCode = 2; result.operatorActionRequired = true; result.reason = 'EXPLICIT_INIT_REQUIRED'; result.localAuthority = false;
      result.remediationArgv = ['aiwg', 'effect', 'keys', 'init', '--workspace', workspace, '--subsystem', 'custom', '--expected-keyid', digest(Buffer.from(provider.publicSpkiDer, 'base64')), '--expected-registry-digest', context.digest, '--interactive'];
    }
    return result;
  } catch (error) {
    result.status = 'refused'; result.registryState = 'repair-needed'; result.exitCode = registryErrorCode(error);
    if (result.exitCode === 1 && result.projectId) { result.registryState = 'enrolled'; result.status = 'expired'; }
    const detail = error instanceof Error ? error.message : 'HOST_REGISTRY_UNAVAILABLE';
    // Only registry-style codes become the reason; fs (ENOENT) and ledger (lowercase) codes stay generic.
    const typed = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : '';
    result.reason = /^[A-Z][A-Z0-9_]{0,127}$/.test(typed) && !/^E[A-Z]+$/.test(typed)
      ? typed : /^[A-Z][A-Z0-9_]{0,127}(?=[:.]|$)/.exec(detail)?.[0] ?? 'HOST_REGISTRY_UNAVAILABLE';
    result.reason = sourceResultReason(error) ?? result.reason;
    result.reasonDetail = explainRegistryError(result.reason, detail);
    result.remediationArgv = ['aiwg', 'effect', 'keys', 'inspect', '--workspace', resolve(workspace), '--format', 'json'];
    if (/NATIVE_TOOL_CLOSURE_CHANGED|REPIN_REQUIRED/.test(result.reason)) result.remediationArgv = ['aiwg', 'effect', 'keys', 'rebind', '--repin-tool'];
    if (result.reason === 'HOST_POLICY_PREIMAGE_CHANGED') result.remediationArgv = ['aiwg', 'effect', 'keys', 'policy', 'recapture'];
    if (/IDENTITY|ARTIFACT_ROOT|SELECTOR|REBIND_REQUIRED/.test(result.reason)) {
      try { result.remediationArgv = rebindArgv(await effectSession(workspace, 'custom')) ?? result.remediationArgv; } catch { /* Preserve inspect when source is ambiguous. */ }
    }
    if (result.reason === 'HOST_ROOT_MISMATCH') {
      try {
        const project = readDiagnosticRegistry()?.registry.projects.find(p => p.workspace.path === resolve(workspace));
        const root = optionalPublic(projectControlPath(workspace, 'security/artifact-trust-root.json')), state = optionalPublic(projectControlPath(workspace, 'security/artifact-trust-state.json'));
        if (project?.acceptedRoot && root && digest(root) === `sha256:${project.acceptedRoot.rootSha256}`) result.remediationArgv = ['aiwg', 'verify', 'trust', 'update', '--workspace', resolve(workspace), '--repair-state', '--expected-root-sha256', project.acceptedRoot.rootSha256, '--expected-state-file-digest', state ? digest(state) : 'absent', '--dry-run'];
      } catch { /* Preserve the bounded inspect prerequisite when exact repair cannot be proved. */ }
    }
    return result;
  }
}
