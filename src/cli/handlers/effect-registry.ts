import { EffectLedgerError } from '../../effects/errors.js';
import { preparePolicyRecapture, isPolicyRecapture } from '../../effects/host-registry/policy-recapture.js';
// Registry lifecycle dispatch precedes the legacy effect argument parser to preserve grouped flags.
import { resolve } from 'node:path';
import type { HandlerContext, HandlerResult } from './types.js';
import { effectSession, type EffectCliDeps } from '../../effects/host.js';
import { adoptionArgv } from '../../effects/host-registry/inventory.js';
import { parseRegistryArgs, absolute, onlyFlags, shellCommand } from '../../effects/host-registry/arguments.js';
import { prepareAdoption, confirmAdoptionKeys, type AdoptionInteraction } from '../../effects/host-registry/adopt.js';
import { planDetachedAdoption, readAdoptionProof, applyDetachedAdoption } from '../../effects/host-registry/detached-adoption.js';
import { explainRegistryError } from '../../effects/host-registry/errors.mjs';
import { registryStatusMessage } from '../../effects/host-registry/status-message.js';
import { prepareRebind } from '../../effects/host-registry/rebind.js';
import { prepareEnrollment } from '../../effects/host-registry/enrollment.js';
import { fillStrictEnrollmentArgs } from '../../effects/host-registry/enrollment-prompts.js';
import { selectedProposal } from '../../effects/host-registry/proposal-selection.js';
import { resumeHostOperation } from '../../effects/host-registry/recovery.js';
import { prepareInit } from '../../effects/host-registry/init.js';
import { prepareRegisteredRecord } from '../../effects/host-registry/registration-routing.js';
import { prepareRetirement } from '../../effects/host-registry/retirement.js';
import { commitOperation, operationOutput, objectDigest } from '../../effects/host-registry/operation.js';
import { authorizeOperation } from '../../effects/host-registry/authorize.js';
import { registryStatus, registryErrorCode } from '../../effects/host-registry/status.js';
import { hostResult } from '../../security/trust-authoring-report.js';
import { publicWorkerChannel } from '../../security/trust-host-read.mjs';
import type { HostOutput } from '../../effects/host-registry/schema-types.js';
import { validateShape } from '../../effects/host-registry/schema.mjs';
const lifecycle = new Set(['init', 'adopt', 'inspect', 'enroll', 'unenroll', 'retire', 'register', 'remove', 'rebind']);
export async function registryKeysCommand(ctx: HandlerContext, deps: EffectCliDeps = {}, interaction: AdoptionInteraction = {}): Promise<HandlerResult | null> {
  const recapture = ctx.args[1] === 'policy' && ctx.args[2] === 'recapture';
  const verb = recapture ? 'policy-write' : ctx.args[1];
  if (['init', 'status'].includes(verb) && deps.keyStore) return null;
  if (ctx.args[0] !== 'keys' || !recapture && !lifecycle.has(verb) && !(verb === 'status' && !deps.keyStore)) return null;
  const detached = ctx.args.some(arg => ['--plan', '--apply-plan', '--approval', '--approver-key-id'].includes(arg));
  let result: HostOutput;
  try {
    const args = parseRegistryArgs(ctx.args.slice(recapture ? 3 : 2));
    if (detached && verb !== 'adopt') throw new Error('INVALID_DETACHED_ADOPTION_FLAGS');
    if (args.flags.has('plan')) {
      const bytes = await planDetachedAdoption(ctx.args.slice(2), interaction.approvalAnchor);
      return { exitCode: 0, message: bytes.toString('utf8'), rawOutput: true };
    }
    if (verb === 'enroll') await fillStrictEnrollmentArgs(args, interaction);
    const workspace = args.flags.has('workspace') ? absolute(args, 'workspace') : resolve(ctx.cwd);
    if (['init', 'status'].includes(verb) && (await effectSession(workspace, 'custom', deps)).deps.keyStore) return null;
    if ((recapture || verb === 'init') && !args.flags.has('workspace')) args.flags.set('workspace', workspace);
    if (args.flags.has('repin-tool') && !args.flags.has('workspace')) args.flags.set('workspace', workspace);
    if ((recapture || args.flags.has('repin-tool')) && !['interactive', 'grant', 'authorize'].some(flag => args.flags.has(flag))) args.flags.set('dry-run', true);
    const existing = args.flags.has('retry') || verb === 'adopt' ? null : await selectedProposal(workspace, args);
    if (detached) {
      const proof = readAdoptionProof(args, interaction.approvalAnchor);
      result = args.flags.has('retry') ? await resumeHostOperation(args, interaction, proof)
        : await applyDetachedAdoption(proof, interaction.approvalAnchor);
    } else if (args.flags.has('retry')) result = await resumeHostOperation(args, interaction);
    else if (existing) {
      if (existing.plan.operation !== verb || recapture && !isPolicyRecapture({ plan: existing.plan, before: existing.view!.registry, after: existing.registry, files: existing.files })) throw new Error('PROPOSAL_OPERATION_MISMATCH');
      result = args.flags.has('dry-run') ? operationOutput(existing, true) : await authorizeOperation(existing, args, interaction);
    } else if (recapture) {
      const prepared = await preparePolicyRecapture(args);
      result = args.flags.has('dry-run') ? operationOutput(prepared, true) : await authorizeOperation(prepared, args, interaction);
    } else if (verb === 'status' || verb === 'inspect') {
      onlyFlags(args, ['workspace', 'show-locators', 'probe']);
      if (args.flags.has('probe') || args.flags.has('show-locators')) throw new Error('EXPLICIT_SOURCE_PROBE_NOT_IMPLEMENTED: read-only registry metadata remains available without these flags');
      result = await registryStatus(workspace); if (verb === 'inspect') result.operation = 'inspect';
    } else if (verb === 'adopt') {
      const prepared = await prepareAdoption(args);
      if (args.flags.has('dry-run')) result = operationOutput(prepared, true);
      else {
        if (!args.flags.has('interactive')) throw new Error('FOREGROUND_TERMINAL_REQUIRED: --interactive is required before any private source is read');
        await confirmAdoptionKeys(prepared, args, interaction);
        result = await commitOperation(prepared, { method: 'terminal', planDigest: objectDigest(prepared.plan), receiptEffectIds: [], at: new Date().toISOString() });
      }
    } else if (verb === 'register') {
      const prepared = await prepareRegisteredRecord(args);
      result = args.flags.has('dry-run') ? operationOutput(prepared, true) : await authorizeOperation(prepared, args, interaction);
    } else if (verb === 'enroll' || verb === 'rebind') {
      const prepared = verb === 'rebind' ? await prepareRebind(args) : await prepareEnrollment(args);
      result = args.flags.has('dry-run') ? operationOutput(prepared, true) : await authorizeOperation(prepared, args, interaction);
    } else if (verb === 'init') {
      const prepared = await prepareInit(args);
      result = args.flags.has('dry-run') ? operationOutput(prepared, true) : await authorizeOperation(prepared, args, interaction);
    } else if (verb === 'retire' || verb === 'unenroll') {
      const prepared = await prepareRetirement(args, verb);
      result = args.flags.has('dry-run') ? operationOutput(prepared, true) : await authorizeOperation(prepared, args, interaction);
    } else {
      throw new Error(`REGISTRY_OPERATION_NOT_IMPLEMENTED: ${verb} isn't available.`);
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'HOST_REGISTRY_UNAVAILABLE';
    const category = error instanceof EffectLedgerError ? error.reason ?? error.code : undefined;
    const typedCode = category?.toUpperCase().replaceAll('-', '_') ?? (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code.toUpperCase().replaceAll('-', '_') : undefined);
    const code = (typedCode && /^[A-Z][A-Z0-9_]{0,127}$/.test(typedCode) ? typedCode : undefined) ?? /^[A-Z][A-Z0-9_]{0,127}(?=[:.]|$)/.exec(detail)?.[0] ?? 'REGISTRY_INPUT_REFUSED';
    result = hostResult(verb as HostOutput['operation'],
      code, registryErrorCode(error));
    result.reasonDetail = explainRegistryError(code, detail);
    if (verb === 'adopt' && code === 'ADMINISTRATIVE_PATH_UNUSABLE') result.reasonDetail += `\nRerun: ${shellCommand(['aiwg', 'effect', ...ctx.args.filter(arg => arg !== '--interactive'), ...(ctx.args.includes('--dry-run') ? [] : ['--dry-run'])])}`;
    const targetIndex = ctx.args.indexOf('--workspace');
    const failedWorkspace = targetIndex >= 0 ? resolve(ctx.args[targetIndex + 1] ?? ctx.cwd) : resolve(ctx.cwd);
    result.remediationArgv = ['aiwg', 'effect', 'keys', 'inspect', '--workspace', failedWorkspace, '--format', 'json'];
    if (code === 'REGISTRY_OPERATION_NOT_IMPLEMENTED' && !publicWorkerChannel()) result.remediationArgv = (await registryStatus(failedWorkspace)).remediationArgv;
    if (verb === 'adopt' && !detached && !publicWorkerChannel()) {
      try {
        const failed = parseRegistryArgs(ctx.args.slice(2));
        const trustPaths = failed.flags.has('trust-root') || failed.flags.has('trust-state')
          ? { root: absolute(failed, 'trust-root'), state: absolute(failed, 'trust-state') } : undefined;
        const guidance = await adoptionArgv(await effectSession(failedWorkspace, 'custom', deps), trustPaths);
        const { argv } = guidance;
        if (guidance.kind === 'policy-refused') { result.reasonDetail += `\n${guidance.detail}`; result.remediationArgv = []; }
        else if (argv[argv.indexOf('--trust') + 1] === 'archive-invalid' || guidance.kind === 'repin') result.adoptArgv = result.remediationArgv = argv;
      } catch { /* Unsafe or ambiguous observations must retain the inspect prerequisite. */ }
    }
  }
  if (verb === 'init' && ['HOST_ACCEPTANCE_UNAVAILABLE', 'HOST_PROJECT_NOT_ENROLLED'].includes(result.reason) && !publicWorkerChannel()) {
    const target = ctx.args.indexOf('--workspace');
    result = await registryStatus(target >= 0 ? resolve(ctx.args[target + 1]) : resolve(ctx.cwd)); result.operation = 'init';
  }
  result.redacted = publicWorkerChannel();
  if (result.redacted) {
    result.remediationArgv = []; result.adoptArgv = []; result.administrativePaths = [];
    if (result.pendingTransaction) result.pendingTransaction.resumeArgv = [];
    result.reason = 'OPERATOR_ACTION_REQUIRED'; delete result.reasonDetail; delete result.review; result.operatorActionRequired = true;
  }
  validateShape('output', result);
  const json = ctx.args.includes('--json') || ctx.args[ctx.args.indexOf('--format') + 1] === 'json';
  const next = (result.registryDigest ? `\nRegistry digest: ${result.registryDigest}` : '') + (result.remediationArgv.length ? `\nNext: ${shellCommand(result.remediationArgv)}` : '');
  return { exitCode: result.exitCode, message: json ? JSON.stringify(result, null, 2) : `${result.review ? JSON.stringify(result.review, null, 2) + '\n' : ''}${(verb === 'status' || ['inspect', 'init'].includes(verb) && result.exitCode !== 0 && !result.reasonDetail) ? registryStatusMessage(result) : result.reasonDetail ?? result.reason}\n${result.diagnostic}${next}`, rawOutput: true };
}
