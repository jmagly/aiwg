import { trustSetupGuidance, renderHostTrustResult } from '../../security/trust-setup-guidance.js';
import { trustAuthoringUsage } from './trust-authoring.js';
import { trustLifecycleUsage } from './trust-help.js';
import { createPublicState, updatePublicState, publicStateTarget } from '../../security/trust-public-state.js';
import { parsePublicTrustState } from '../../effects/host-registry/trust-state.js';
import { existsSync, statSync, realpathSync } from 'node:fs';
import path from 'node:path';

import {
  bootstrapTrustRoot,
  verifyRootTransition,
} from '../../security/artifact-trust.js';
import { verifyArtifact, type ArtifactVerificationResult } from '../../security/artifact-verifier.js';
import { publicArtifactResult } from '../../security/artifact-result.js';
import { verificationHostContext, PublicHostReadError, publicWorkerChannel } from '../../security/trust-host-read.mjs';
import { hostResult } from '../../security/trust-authoring-report.js';
import { readPublicFile, parsePublicJson } from '../../security/trust-public-io.js';
import { parsePublicTrustRoot, inspectionProgress, validateNextBody } from '../../security/trust-authoring.js';
import { projectControlPath } from '../../config/project-artifacts-runtime.mjs';
import type { CommandHandler, HandlerContext, HandlerResult } from './types.js';

const MAX_BYTES = 32 * 1024 * 1024;

function usage(): string {
  return [
    'aiwg verify — Verify cross-asset provenance using explicit trust policy',
    '',
    'Usage:',
    '  aiwg verify <artifact> --attestation <file-or-https-url> --policy <root.json>',
    '      [--state <file>] [--root-fingerprint <sha256>] [--material <uri>=<file>]...',
    '      [--asset-type <type> --namespace <name> --channel <name>]',
    '      [--offline] [--json] [--allow-policy-exempt] [--no-write-state] [--host-accepted]',
    '  aiwg verify trust bootstrap --root <file> --fingerprint <sha256> [--state <file>]',
    '  aiwg verify trust update --current <file> --next <file> [--state <file>] --archive-dir <dir> [--dry-run]',
    '  aiwg verify trust repin --workspace <dir> --previous-root <file> --root <file> --fingerprint <sha256>',
    '      --pin-source same-computer|checked-elsewhere [--ack-same-computer] --interactive [--dry-run]',
    '      [--expected-registry-digest sha256:HEX] [--ack-dropped-revocations sha256:PLAN]',
    '  aiwg verify trust status [--state <file>] [--json]',
    '',
    'Trust is never inferred from DSSE keyid or embedded outer public keys.',
    'Generic verify never writes trust state. No independent check.',
    trustAuthoringUsage(), trustLifecycleUsage(),
  ].join('\n');
}

function valueAfter(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

function resolve(cwd: string, file: string): string {
  return path.isAbsolute(file) ? file : path.resolve(cwd, file);
}

function checkedRead(file: string): Buffer {
  return readPublicFile(file);
}
function fileAliases(a: string, b: string): boolean {
  if (a === b) return true;
  try { const x = statSync(a), y = statSync(b); return x.ino === y.ino && x.dev === y.dev; }
  catch { return false; }
}

async function readLocation(location: string, cwd: string, offline: boolean, signal?: AbortSignal): Promise<Buffer> {
  if (!/^https?:\/\//i.test(location)) return checkedRead(resolve(cwd, location));
  if (offline) throw new Error('offline mode forbids network locations');
  if (!location.startsWith('https://')) throw new Error('remote verification inputs must use HTTPS');
  const response = await fetch(location, { redirect: 'follow', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000) });
  if (!response.ok || !response.url.startsWith('https://')) throw new Error(`HTTPS input failed closed (${response.status})`);
  const contentLength = Number(response.headers.get('content-length') ?? 0);
  if (contentLength > MAX_BYTES) throw new Error('remote input exceeds the safety limit');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_BYTES) throw new Error('remote input exceeds the safety limit');
  return bytes;
}

function renderHuman(outcome: ArtifactVerificationResult): string {
  return [
    `${outcome.status}: ${outcome.artifact.name}`,
    `  SHA-256: ${outcome.artifact.sha256}`,
    `  Policy: ${outcome.policy ?? 'unavailable'}`,
    `  Identities: ${outcome.identities.join(', ') || 'none'}`,
    `  Root version: ${outcome.rootVersion ?? 'unavailable'}`,
    ...outcome.diagnostics.map(diagnostic => `  ${diagnostic.code}: ${diagnostic.message}`),
    'No independent check.',
  ].join('\n');
}

async function trustCommand(ctx: HandlerContext): Promise<HandlerResult> {
  const { trustAuthoringCommand } = await import('./trust-authoring.js');
  const authored = await trustAuthoringCommand(ctx);
  if (authored) return authored;
  const action = ctx.args[1];
  if (['bootstrap', 'update', 'repin'].includes(action) && publicWorkerChannel()) throw new PublicHostReadError('ROLE_BOUNDARY_HOST_AUTHORITY_UNAVAILABLE', 7);
  const workspace = resolve(ctx.cwd, valueAfter(ctx.args, '--workspace') ?? ctx.cwd);
  const stateFile = resolve(ctx.cwd, valueAfter(ctx.args, '--state') ?? projectControlPath(workspace, 'security/artifact-trust-state.json'));
  if (action === 'status') {
    const json = ctx.args.includes('--json');
    if (!existsSync(stateFile)) {
      const absent = hostResult('status', 'TRUST_STATE_MISSING', 3); absent.status = 'no-root';
      return { exitCode: absent.exitCode, message: json ? JSON.stringify(absent, null, 2) : 'Trust state is missing.\nNo independent check.', rawOutput: json };
    }
    const state = parsePublicTrustState(checkedRead(stateFile));
    const result = hostResult('status', 'PUBLIC_TRUST_STATE');
    result.rootVersion = state.rootVersion; result.rootSha256 = state.rootSha256;
    const liveRoot = projectControlPath(workspace, 'security/artifact-trust-root.json');
    if (existsSync(liveRoot) && !valueAfter(ctx.args, '--state')) {
      const { context } = verificationHostContext(workspace, liveRoot, stateFile, checkedRead(liveRoot), state);
      if (context) {
        result.projectId = context.project.id; result.acceptedRoot = context.project.acceptedRoot;
        result.adminPolicy = context.project.adminPolicy; result.approvalPolicy = context.project.approvalPolicy;
      }
    }
    return {
      exitCode: 0,
      message: json ? JSON.stringify(result, null, 2) : `Root v${state.rootVersion} ${state.rootSha256}\nTrusted time: ${state.trustedTime}\nChannels: ${Object.keys(state.channels).length}\nNo independent check.`,
      rawOutput: json,
    };
  }
  if (action === 'bootstrap' || action === 'update' || action === 'repin') {
    const liveRoot = projectControlPath(workspace, 'security/artifact-trust-root.json');
    const liveState = projectControlPath(workspace, 'security/artifact-trust-state.json');
    const control = (file: string): boolean => {
      let actual = file;
      try { actual = realpathSync(file); } catch { actual = publicStateTarget(file); }
      return /(?:^|\/)\.aiwg\/security(?:\/|$)/.test(file) || /(?:^|\/)\.aiwg\/security(?:\/|$)/.test(actual);
    };
    if (action === 'repin' || !valueAfter(ctx.args, '--state') || ctx.args.includes('--workspace') || fileAliases(stateFile, liveState) || control(stateFile)
      || ['--root', '--current', '--next'].some(flag => { const file = valueAfter(ctx.args, flag); return file && (fileAliases(resolve(ctx.cwd, file), liveRoot) || control(resolve(ctx.cwd, file))); })) {
      const { installAcceptedTrust } = await import('../../security/trust-paired-installer.js');
      const installed = await installAcceptedTrust({ operation: action, workspace, args: ctx.args });
      const json = ctx.args.includes('--json');
      const review = action === 'repin' && installed.review ? `${JSON.stringify(installed.review.plan, null, 2)}\n` : '';
      return { exitCode: installed.exitCode, message: json ? JSON.stringify(installed, null, 2) : `${review}${renderHostTrustResult(installed)}`, rawOutput: json };
    }
  }
  if (action === 'bootstrap') {
    const rootFile = valueAfter(ctx.args, '--root');
    const fingerprint = valueAfter(ctx.args, '--fingerprint');
    if (!rootFile || !fingerprint) throw new Error('trust bootstrap requires --root and --fingerprint');
    if (existsSync(stateFile)) throw new Error('Generic bootstrap requires absent non-live state');
    const bytes = checkedRead(resolve(ctx.cwd, rootFile)), root = parsePublicTrustRoot(bytes);
    const progress = inspectionProgress(root);
    if (!progress.newQuorum?.satisfied || root.signed.root.keyIds.some(id => !progress.newQuorum?.validIdentityIds.includes(id))) throw new Error('Initial trust requires every root member signature');
    const bootstrapped = bootstrapTrustRoot(bytes, fingerprint);
    createPublicState(stateFile, bootstrapped.state);
    return { exitCode: 0, message: `Bootstrapped public state for root v${bootstrapped.root.signed.version} at ${stateFile}. State only; root not installed for authorization.\nNo independent check.` };
  }
  if (action === 'update') {
    const current = valueAfter(ctx.args, '--current');
    const next = valueAfter(ctx.args, '--next');
    if (!current || !next) throw new Error('trust update requires --current and --next');
    if (!existsSync(stateFile)) throw new Error('Trust state is missing');
    const currentBytes = checkedRead(resolve(ctx.cwd, current)), nextBytes = checkedRead(resolve(ctx.cwd, next));
    const currentRoot = parsePublicTrustRoot(currentBytes), candidate = parsePublicTrustRoot(nextBytes);
    validateNextBody(currentRoot, candidate.signed);
    const progress = inspectionProgress(candidate, currentRoot);
    if (!progress.oldQuorum?.satisfied || !progress.newQuorum?.satisfied || progress.missingPossession.length) throw new Error('Transition requires both normalized quorums and joining-member signatures');
    const transition = verifyRootTransition(
      currentBytes,
      nextBytes,
      parsePublicTrustState(checkedRead(stateFile)),
    );
    const preview = updatePublicState(stateFile, transition.state, valueAfter(ctx.args, '--archive-dir') ? resolve(ctx.cwd, valueAfter(ctx.args, '--archive-dir')!) : undefined, ctx.args.includes('--dry-run'));
    if (ctx.args.includes('--dry-run')) return { exitCode: 0, message: JSON.stringify({ ...preview, independentCheck: false }), rawOutput: true };
    return { exitCode: 0, message: `Updated public state to v${transition.state.rootVersion} at ${stateFile}. State only; root not installed for authorization.\nNo independent check.` };
  }
  return { exitCode: 1, message: usage() };
}

export const artifactVerifyHandler: CommandHandler = {
  id: 'verify',
  name: 'Artifact Verification',
  description: 'Verify cross-asset DSSE provenance and manage trust roots',
  category: 'utility',
  aliases: [],

  async help(): Promise<HandlerResult> {
    return { exitCode: 0, message: usage() };
  },

  async execute(ctx: HandlerContext): Promise<HandlerResult> {
    if (ctx.args.includes('--help') || ctx.args.includes('-h') || ctx.args.length === 0) return { exitCode: 0, message: usage() };
    try {
      if (ctx.args[0] === 'trust') return await trustCommand(ctx);
      const explicitArtifact = valueAfter(ctx.args, '--artifact');
      const positionalArtifact = ctx.args[0].startsWith('--') ? undefined : ctx.args[0];
      if (explicitArtifact && positionalArtifact) throw new Error('Choose --artifact or one positional artifact');
      const artifactLocation = explicitArtifact ?? positionalArtifact;
      if (!artifactLocation) throw new Error('An artifact is required');
      const rootFile = valueAfter(ctx.args, '--policy');
      if (!rootFile) throw new Error('--policy <root.json> is required');
      const offline = ctx.args.includes('--offline');
      const attestationLocation = valueAfter(ctx.args, '--attestation') ?? `${artifactLocation}.aiwg-attestation.json`;
      const workspace = resolve(ctx.cwd, valueAfter(ctx.args, '--workspace') ?? ctx.cwd);
      const rootPath = resolve(ctx.cwd, rootFile);
      const rootBytes = checkedRead(rootPath);
      parsePublicTrustRoot(rootBytes);
      const stateFile = resolve(ctx.cwd, valueAfter(ctx.args, '--state') ?? projectControlPath(workspace, 'security/artifact-trust-state.json'));
      let state = existsSync(stateFile) ? parsePublicTrustState(checkedRead(stateFile)) : undefined;
      const fingerprint = valueAfter(ctx.args, '--root-fingerprint');
      if (fingerprint) {
        if (!ctx.args.includes('--no-write-state') || !valueAfter(ctx.args, '--state')
          || fileAliases(rootPath, projectControlPath(workspace, 'security/artifact-trust-root.json'))
          || fileAliases(stateFile, projectControlPath(workspace, 'security/artifact-trust-state.json'))
          || ctx.args.includes('--host-accepted')) throw new Error('Memory bootstrap requires explicit non-live --state and --no-write-state');
        if (!state) state = bootstrapTrustRoot(rootBytes, fingerprint).state;
      }
      const host = verificationHostContext(workspace, rootPath, stateFile, rootBytes, state, ctx.args.includes('--host-accepted'));
      const [artifactBytes, attestationBytes] = await Promise.all([
        readLocation(artifactLocation, ctx.cwd, offline, ctx.signal),
        readLocation(attestationLocation, ctx.cwd, offline, ctx.signal),
      ]);
      const materials = new Map<string, Uint8Array>();
      for (let index = 0; index < ctx.args.length; index += 1) {
        if (ctx.args[index] !== '--material') continue;
        const spec = ctx.args[index + 1] ?? '';
        const separator = spec.lastIndexOf('=');
        if (separator <= 0) throw new Error('--material must use <uri>=<file>');
        materials.set(spec.slice(0, separator), checkedRead(resolve(ctx.cwd, spec.slice(separator + 1))));
      }
      const outcome = await verifyArtifact({
        artifactBytes,
        artifactName: /^https:\/\//.test(artifactLocation) ? new URL(artifactLocation).pathname.split('/').pop() ?? artifactLocation : path.basename(artifactLocation),
        attestation: parsePublicJson(attestationBytes),
        rootBytes,
        state,
        materials,
        ...(
          valueAfter(ctx.args, '--asset-type') && valueAfter(ctx.args, '--namespace') && valueAfter(ctx.args, '--channel')
            ? { expectedScope: {
              assetType: valueAfter(ctx.args, '--asset-type')!,
              namespace: valueAfter(ctx.args, '--namespace')!,
              channel: valueAfter(ctx.args, '--channel')!,
            } }
            : {}
        ),
        offline,
      });
      // Recheck host acceptance after asynchronous input reads; verification has no writer path.
      verificationHostContext(workspace, rootPath, stateFile, rootBytes, state, host.mode === 'host-accepted');
      const json = ctx.args.includes('--json');
      const publicResult = publicArtifactResult(outcome, host.mode, ctx.args.includes('--allow-policy-exempt'));
      return { exitCode: publicResult.exitCode, message: json ? JSON.stringify(publicResult, null, 2) : renderHuman(outcome), rawOutput: json };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof PublicHostReadError || (error instanceof Error && 'exitCode' in error && 'code' in error)) {
        const code = Number((error as PublicHostReadError).exitCode) as 2 | 3 | 5 | 6 | 7;
        const result = hostResult(ctx.args[0] === 'trust' && ctx.args[1] === 'status' ? 'status' : 'verify', (error as PublicHostReadError).code, code);
        result.redacted = publicWorkerChannel();
        trustSetupGuidance(result, resolve(ctx.cwd, valueAfter(ctx.args, '--workspace') ?? ctx.cwd));
        return { exitCode: code, message: ctx.args.includes('--json') ? JSON.stringify(result, null, 2) : renderHostTrustResult(result), rawOutput: ctx.args.includes('--json') };
      }
      return { exitCode: 27, message: ctx.args.includes('--json') ? JSON.stringify({
        schemaVersion: 'aiwg.verify.result.v2', status: 'malformed', exitCode: 27,
        independentCheck: false, diagnostic: 'No independent check.', localAuthority: false, verificationMode: 'public-read-only',
        artifact: { name: ctx.args[0] ? path.basename(ctx.args[0]) : 'unknown', sha256: '0'.repeat(64) },
        identities: [], diagnostics: [{ code: 'CLI_INPUT_ERROR', message }],
      }, null, 2) : `malformed: ${message}\nNo independent check.`, rawOutput: ctx.args.includes('--json') };
    }
  },
};
