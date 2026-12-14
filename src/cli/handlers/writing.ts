import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { WritingValidationError, writingFailure, writingStep } from '../../writing/writing-errors.js';
import { writingDependency } from '../../writing/writing-dependency-errors.js';
import type { CommandHandler, HandlerContext, HandlerResult } from './types.js';
import { parseWritingBrief, prepareWritingBrief, applyProofreadCorrections, writingBriefHash } from '../../writing/writing-brief.js';
import { assessWritingFidelity } from '../../writing/fidelity.js';
import { WriterProfileStore } from '../../writing/writer-profile-store.js';
import { compileWriterProfile } from '../../writing/writer-profile.js';
import { createWritingReceipt, writeWritingReceipt } from '../../writing/writing-receipt.js';
import { resolveOutputModes } from '../../output-modes/registry.js';
import { resolveProjectAiwgDirForWrite } from '../../config/project-artifacts.js';
import { readAiwgConfig } from '../../config/aiwg-config.js';
import { resolveArtifactOutputs, writeArtifactOutputs } from '../../artifacts/output-policy.js';
import type { WritingChannel } from '../../writing/channel-packs.js';
import { campaignReport } from '../../writing/campaign-report.js';
import { claimLedgerReport } from '../../writing/claim-ledger-report.js';

async function execute(ctx: HandlerContext): Promise<HandlerResult> {
  if (ctx.args[0] === 'evaluate') { const { voiceEvaluationReport } = await import('../../writing/voice-evaluation-report.js'); return { exitCode: 0, rawOutput: true, message: await writingDependency('evaluation', () => voiceEvaluationReport(ctx.cwd, ctx.args.slice(1))) }; }
  if (ctx.args[0] === 'check') return claimLedgerReport(ctx.cwd, ctx.args.slice(1));
  if (ctx.args.includes('--cross') || ctx.args.includes('--structure')) return { exitCode: 0, rawOutput: true, message: await writingDependency('campaign.inputs', () => campaignReport(ctx.cwd, ctx.args)) };
  const [action, ...args] = ctx.args;
  if (!['plan', 'proofread'].includes(action)) throw writingFailure('unknown-action', 'action', 'Expected writing plan or proofread.');
  const flags: Record<string, string> = {};
  const corrections: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const key = args[index];
    if (key === '--json') { if (flags[key]) throw writingFailure('duplicate-option', '--json', 'Duplicate writing command option.'); flags[key] = 'true'; continue; }
    const value = args[++index];
    if (!['--brief', '--profile', '--channel', '--output', '--correction'].includes(key) || !value || value.startsWith('--')) throw writingFailure('invalid-option', ['--brief', '--profile', '--channel', '--output', '--correction'].includes(key) ? key : 'options', 'Unknown option or missing value.');
    if (key === '--correction') corrections.push(value);
    else { if (flags[key]) throw writingFailure('duplicate-option', key, 'Duplicate writing command option.'); flags[key] = value; }
  }
  for (const key of ['--brief', '--profile']) if (!flags[key]) throw writingFailure('required-option', key, 'Required writing command option.');
  if (!/^[a-z0-9][a-z0-9.-]{0,79}$/.test(flags['--profile']) || flags['--profile'].includes('..')) throw writingFailure('invalid-profile-id', '--profile', 'Invalid writer profile ID.');
  const channel = flags['--channel'] ?? 'engineering';
  if (!['article', 'social', 'email', 'engineering', 'conversation'].includes(channel)) throw writingFailure('unknown-channel', '--channel', 'Unknown writing channel.');
  const brief = parseWritingBrief(await writingStep('--brief', async () => JSON.parse(await readFile(path.resolve(ctx.cwd, flags['--brief']), 'utf8'))));
  const resolved = await writingDependency('outputModes', () => resolveOutputModes(ctx.cwd, ctx.frameworkRoot, [`writer-${flags['--profile']}`]));
  const selected = resolved.modes.find(mode => mode.id === `writer-${flags['--profile']}`)!;
  if (!selected || !['project', 'user'].includes(selected.source)) throw writingFailure('stored-writer-required', '--profile', 'A stored writer sidecar is required.');
  const profile = await writingDependency('--profile', () => new WriterProfileStore({ cwd: ctx.cwd, scope: selected.source as 'project' | 'user' }).read(flags['--profile']));
  const compiled = await writingDependency('--profile', () => compileWriterProfile(profile));
  let selectedCorrections: string[] = [];
  let output: string;
  let extension: string;
  let validators: Array<{ id: string; version: string; outcome: 'pass' }>;
  if (action === 'plan') {
    if (corrections.length) throw writingFailure('correction-requires-proofread', '--correction', 'Correction selection is only valid for proofreading.');
    output = JSON.stringify(prepareWritingBrief(brief, { profileId: profile.id, channel: channel as WritingChannel }), null, 2) + '\n';
    extension = 'json'; validators = [{ id: 'writing-brief-schema', version: '1', outcome: 'pass' }];
  } else {
    if (brief.operation !== 'proofread-only') throw writingFailure('proofread-operation-required', 'operation', 'Proofreading requires a proofread-only brief.');
    selectedCorrections = corrections.length ? corrections : brief.permissions.corrections.map(correction => correction.id);
    const result = applyProofreadCorrections(brief, selectedCorrections);
    if (!result.valid) throw new WritingValidationError(result.diagnostics);
    const original = brief.inputs.find(input => input.id === brief.sourceInputId)!.text;
    const selectedBrief = { ...brief, permissions: { ...brief.permissions, corrections: brief.permissions.corrections.filter(correction => selectedCorrections.includes(correction.id)) } };
    const fidelity = assessWritingFidelity(original, result.text, selectedBrief);
    if (fidelity.outcome === 'fail') throw writingFailure('fidelity-rejected', 'sourceInputId', 'Proofreading fidelity guard rejected the result.', brief.sourceInputId);
    output = result.text; extension = 'txt';
    validators = [{ id: 'authorized-proofread-corrections', version: '1', outcome: 'pass' }];
    if (fidelity.outcome === 'pass') validators.push({ id: 'conservative-literal-review', version: '1', outcome: 'pass' });
  }
  const config = await writingDependency('projectConfig', () => readAiwgConfig(ctx.cwd));
  const destinations = resolveArtifactOutputs({ project: config?.artifact_outputs, supportedDestinations: ['local-file'], explicitDestinations: flags['--output'] ? ['local-file'] : [] });
  if (flags['--output'] && !destinations.presentations.includes('local-file')) throw writingFailure('local-export-disabled', '--output', 'Local presentation export is disabled by project artifact policy.');
  if (ctx.dryRun) return { exitCode: 0, rawOutput: true, message: JSON.stringify({ valid: true, action, writes: false, selected: resolved.modes.map(mode => mode.id), modelExecution: 'none' }) };
  const id = `wr-${randomUUID()}`;
  const root = await writingDependency('artifactRoot', () => resolveProjectAiwgDirForWrite(ctx.cwd));
  const canonical = path.join(root, 'writing', 'outputs', `${id}.${extension}`);
  const receipt = await writingDependency('receipt', () => createWritingReceipt({
    id, operation: brief.operation,
    profile: { id: profile.id, version: profile.version, revision: profile.revision, cacheEpoch: profile.cacheEpoch, compiledModeSha256: writingBriefHash(JSON.stringify(compiled.profile)), fallback: compiled.fallback },
    modes: resolved.modes.map(({ source: _source, sourcePath: _sourcePath, scope: _scope, ...mode }) => ({ id: mode.id, version: mode.version, profileSha256: writingBriefHash(JSON.stringify(mode)) })),
    state: { selected: resolved.modes.map(mode => mode.id), delivered: [], applied: [], validated: [], deliveredTo: 'none', fallback: 'none' },
    operationConfig: { action: action as 'plan' | 'proofread', correctionIds: selectedCorrections, channel: channel as WritingChannel },
    modelPrompt: { execution: 'none', promptSha256: writingBriefHash(JSON.stringify(brief)) },
    inputs: [{ id: 'brief', role: 'brief', sha256: writingBriefHash(JSON.stringify(brief)) }, ...brief.inputs.map(input => ({ id: `input-${writingBriefHash(input.id)}`, role: input.kind, sha256: input.sha256 }))],
    output: { sha256: writingBriefHash(output), path: canonical },
    budget: { limit: 0, used: 0, unit: 'tokens', measurement: 'exact', tokenizerId: 'no-model-call', tokenizerVersion: '1' },
    fallback: { applied: false }, validators, authorAcceptance: { status: 'pending' },
  }));
  let recorded: Awaited<ReturnType<typeof writeWritingReceipt>>;
  let presentation: string | undefined;
  await writingDependency('artifactProvenance', () => writeArtifactOutputs({
    artifactRoot: root, project: config?.artifact_outputs,
    supportedDestinations: flags['--output'] ? ['local-file'] : [], explicitDestinations: flags['--output'] ? ['local-file'] : [],
    async writeCanonical() {
      await writingStep('canonicalOutput', async () => {
        await mkdir(path.dirname(canonical), { recursive: true, mode: 0o700 });
        await writeFile(canonical, output, { flag: 'wx', mode: 0o600 });
      });
      recorded = await writingDependency('receipt', () => writeWritingReceipt(ctx.cwd, receipt));
      return canonical;
    },
    async present() {
      presentation = path.resolve(ctx.cwd, flags['--output']);
      await writingStep('--output', () => writeFile(presentation!, output, { flag: 'wx', mode: 0o600 }));
      return presentation;
    },
  }));
  return { exitCode: 0, rawOutput: true, message: JSON.stringify({ canonical, receipt: recorded!.path, presentation, action, selected: resolved.modes.map(mode => mode.id), appliedModes: [], modelExecution: 'none', publicationApproval: false }) };
}

export const writingHandler: CommandHandler = {
  id: 'writing', name: 'Writing', description: 'Prepare grounded writing plans and apply authorized proofreading corrections', category: 'project', aliases: [],
  async help() { return { exitCode: 0, rawOutput: true, message: [
    'aiwg writing plan --brief <brief.json> --profile <id> [--channel article|social|email|engineering|conversation] [--output <new-file>] [--json]',
    'aiwg writing proofread --brief <brief.json> --profile <id> [--correction <id>]... [--output <new-file>] [--json]',
    'aiwg writing evaluate --input <study.json> [--calibration <calibration.json>] [--current <current.json>] [--json]  Read-only advisory research report',
    'aiwg writing --cross [--structure] [--json] [--arcs] <file-or-dir>...  Review one campaign without writing files',
    '--arcs adds advisory English lexical narrative tags and a dominant-arc flag; --cross never gates publication.',
    'aiwg writing --structure [--json] <file-or-dir>...  Advisory structure review; no scores, gates or model calls',
    'aiwg writing check --ledger <ledger.json> [--baseline <original.md>] [--json] [--strict] <copy.md>...  Advisory claim checks; --strict opts into exit 2 on findings',
    '--json emits structured validation errors with stable reasons and affected fields or IDs; private source text is omitted.',
    'Proofreading applies listed author-authorized corrections (all by default), without a model or voice rewrite.',
    'Canonical output and a receipt are written first. Optional local exports require a new file and project-policy allowance.',
    'Mode selections are inspected; this command does not claim provider response interception or publication approval.',
  ].join('\n') }; },
  async execute(ctx) {
    try { return await execute(ctx); }
    catch (error) {
      if (error instanceof WritingValidationError) return {
        exitCode: 1, ...(ctx.args.includes('--json') ? { rawOutput: true, message: JSON.stringify({ valid: false, diagnostics: error.diagnostics }) } : { message: error.message }),
      };
      if (ctx.args[0] === 'check') return { exitCode: 1, message: 'Claim check failed. Check the ledger, copy paths and options. Private source text is omitted.' };
      if (error instanceof RangeError && error.message === 'Campaign exceeds 200 documents; split it into smaller campaign sets.') return {
        exitCode: 1, ...(ctx.args.includes('--json') ? { rawOutput: true, message: JSON.stringify({ valid: false, diagnostics: writingFailure('campaign-size-limit', 'campaign.inputs', error.message).diagnostics }) } : { message: error.message }),
      };
      const message = 'Writing operation failed. Check the brief, profile, correction IDs, output destination and artifact policy. Private source text is omitted; any completed canonical artifacts remain available.';
      return { exitCode: 1, ...(ctx.args.includes('--json') ? { rawOutput: true, message: JSON.stringify({ valid: false, diagnostics: [{ code: 'unexpected', reason: 'unexpected-failure', field: 'writing', message }] }) } : { message }) };
    }
  },
};
