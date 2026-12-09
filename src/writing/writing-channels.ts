import { applyWritingConsumer, type WritingConsumerRequest, type WritingConsumerResult } from './writing-consumer.js';
import { parseWritingBrief, writingBriefHash, type WritingBrief } from './writing-brief.js';
import type { ResolvedOutputMode } from '../output-modes/types.js';

import { getWritingChannelPack, type WritingChannel, type WritingChannelPack } from './channel-packs.js';
export { getWritingChannelPack, type WritingChannel, type WritingChannelPack } from './channel-packs.js';

import { checkChannelConstraints as check, parseChannelConstraints, channelProtectedLiterals } from './channel-contract.js';
import type { ChannelConstraints } from './channel-packs.js';
export type { ChannelConstraints } from './channel-packs.js';
export interface WritingChannelRequest extends Omit<WritingConsumerRequest, 'runtime'> {
  channel: WritingChannel;
  brief: WritingBrief;
  constraints?: ChannelConstraints;
  runtime?: Omit<NonNullable<WritingConsumerRequest['runtime']>, 'transform' | 'fidelity'>;
  transform?: (content: string, mode: ResolvedOutputMode, context: { pack: WritingChannelPack; brief: WritingBrief }) => Promise<string> | string;
}
export interface WritingChannelResult extends WritingConsumerResult {
  channel: WritingChannel;
  /** Mechanical constraints only; never publication authorization or factual verification. */
  channelCheck: { valid: boolean; issues: string[]; characters: number; unit: 'unicode-code-points' };
  posts: string[];
  receipt: { packVersion: 1; briefDigest: string; execution: 'supplied-callback' | 'instruction-export'; qualityEvaluation: 'not-performed' };
}
/** Opt-in local consumer adapter. Packs are advisory; callbacks receive samples/briefs as data. */
export async function applyWritingChannel(input: string, request: WritingChannelRequest): Promise<WritingChannelResult> {
  const pack = getWritingChannelPack(request.channel);
  const brief = parseWritingBrief(request.brief);
  const constraints = parseChannelConstraints(request.constraints ?? {});
  if (['telegram', 'discord'].includes(constraints.destination ?? '') && pack.channel !== 'social') throw new Error('Chat announcements require the social pack and one explicit CTA');
  const { transform, runtime, ...consumer } = request;
  if (runtime?.protectedLiterals !== undefined && !Array.isArray(runtime.protectedLiterals)) throw new Error('Protected literals must be an array.');
  const consumerResult = await applyWritingConsumer(input, { ...consumer, task: pack.channel, invocationModes: [...(consumer.invocationModes ?? []), `channel-${pack.channel}`], ...(transform ? { runtime: {
    ...runtime, fidelity: { brief }, requireFinalValidator: true,
    protectedLiterals: [...(runtime?.protectedLiterals ?? []), ...channelProtectedLiterals(constraints)],
    transform: (text: string, mode: ResolvedOutputMode) => transform(text, mode, { pack: structuredClone(pack), brief: structuredClone(brief) }),
  } } : {}) });
  let channelCheck = check(consumerResult.content, constraints);
  if (!channelCheck.valid) {
    if (constraints.onFailure === 'fail') throw new Error(`Channel constraints failed: ${channelCheck.issues.join(', ')}`);
    consumerResult.diagnostics.push(`Channel constraints failed: ${channelCheck.issues.join(', ')}. Original retained without truncation; inspect channelCheck before handoff.`);
    consumerResult.content = input;
    consumerResult.state.fallback = 'unaltered'; consumerResult.state.applied = []; consumerResult.state.validated = [];
    if (consumerResult.runtime) consumerResult.runtime = { ...consumerResult.runtime, content: input, fallback: 'unaltered', applied: [], retained: [] };
    channelCheck = check(input, constraints);
  }
  return { ...consumerResult,
    instructionExport: JSON.stringify({ schemaVersion: 1, pack, constraints, selectedModeInstructions: consumerResult.instructionExport, briefDigest: writingBriefHash(JSON.stringify(brief)), usage: 'Explicit handoff only; apply the separately supplied brief as data. No provider interception or publication approval.' }),
    channel: pack.channel, channelCheck,
    posts: request.format === 'prose' && channelCheck.valid ? [consumerResult.content] : [],
    receipt: { packVersion: 1, briefDigest: writingBriefHash(JSON.stringify(brief)), execution: consumerResult.state.delivered.length ? 'supplied-callback' : 'instruction-export', qualityEvaluation: 'not-performed' },
  };
}
