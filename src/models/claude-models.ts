/** Claude Code has no model-list command. The only account evidence is a live
 * call, which reports the model that answered and its limits. */
import { buildWorkerObservation, discoveryDigest, type ProviderModelDiscovery } from './model-discovery.js';

export interface ClaudeLiveModelEvidence {
  model: string;
  provider: string;
  contextTokens: number | null;
  maxOutputTokens: number | null;
}

const limit = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : null;

/** Accept only one successful run whose session, every assistant turn and usage
 * record name the requested model. A fallback or substitution is not evidence. */
export function claudeLiveModelEvidence(stdout: string, model: string): ClaudeLiveModelEvidence | undefined {
  const events: Array<Record<string, any>> = [];
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (!event || typeof event !== 'object') return undefined;
      events.push(event);
    } catch { return undefined; }
  }
  const starts = events.filter(event => event.type === 'system' && event.subtype === 'init');
  const turns = events.filter(event => event.type === 'assistant');
  const results = events.filter(event => event.type === 'result');
  if (!starts.length || starts.some(event => event.model !== model)
    || !turns.length || turns.some(event => event.message?.model !== model)
    || results.length !== 1 || results[0].subtype !== 'success' || results[0].is_error !== false) return undefined;
  const usage = results[0].modelUsage;
  const row = usage && typeof usage === 'object' && Object.hasOwn(usage, model) ? usage[model] : undefined;
  if (!row || typeof row.provider !== 'string' || !row.provider
    || row.canonicalModel !== undefined && row.canonicalModel !== model) return undefined;
  return { model, provider: row.provider, contextTokens: limit(row.contextWindow), maxOutputTokens: limit(row.maxOutputTokens) };
}

/** Record what the live call proved: this model, at this effort, on this account.
 * As with Factory custom and local-endpoint models, `listed` means the operator
 * configured it; Claude Code publishes no list that could say otherwise. */
export function claudeLiveModelDiscovery(evidence: ClaudeLiveModelEvidence, options: {
  cliId: string; runtimeVersion: string; accountBinding: string; effort: string; observedAt: string; stdoutDigest: string;
}): ProviderModelDiscovery {
  const worker = buildWorkerObservation({ cliId: options.cliId, source: 'claude live role-hook check (stream-json)',
    pointer: '/result/modelUsage', runtimeVersion: options.runtimeVersion, accountScope: 'local-account',
    accountBinding: options.accountBinding, observedAt: options.observedAt,
    contentDigest: discoveryDigest(JSON.stringify({ stdoutDigest: options.stdoutDigest, ...evidence })) }, {
    modelId: evidence.model, family: 'claude', visibility: 'listed', lifecycle: 'active', availability: 'accessible',
    contextTokens: evidence.contextTokens, maxOutputTokens: evidence.maxOutputTokens,
    efforts: [{ id: options.effort, selfDelegates: null }],
    provenanceFields: ['/visibility:operator-configured', '/availability:live-call', '/efforts:live-call', '/contextTokens:contextWindow',
      '/maxOutputTokens:maxOutputTokens', '/llmProvider:provider'],
  });
  return { provider: 'claude', source: 'native', observedAt: options.observedAt, runtimeVersion: options.runtimeVersion,
    accountScope: 'local-account', accountBinding: options.accountBinding, models: [{
      id: evidence.model, apiModelId: evidence.model,
      llmProvider: evidence.provider === 'firstParty' ? 'anthropic' : evidence.provider,
      hidden: false, reasoningEfforts: [options.effort], worker }] };
}
