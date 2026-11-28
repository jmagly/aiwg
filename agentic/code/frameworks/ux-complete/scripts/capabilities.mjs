// Resolve UX contracts through callable skills; host hooks own invocation and artifact I/O.
import { readFileSync } from 'node:fs';

const registry = JSON.parse(readFileSync(new URL('../provider-implementations.json', import.meta.url), 'utf8'));
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

function validateOptions(tier, callableSkills) {
  if (!['quick', 'standard', 'full'].includes(tier)) throw new Error(`Invalid UX tier: ${tier}`);
  if (!Array.isArray(callableSkills) || !callableSkills.every(nonempty)) {
    throw new Error('callableSkills must be an array of exact callable skill names');
  }
}

function candidates(capability, tier, callableSkills) {
  validateOptions(tier, callableSkills);
  if (!Object.hasOwn(registry.implementations, capability)) return [];
  const entry = registry.implementations[capability];
  const available = new Set(callableSkills);
  const seen = new Set();
  return [
    ...entry.providers.filter(item => item.tiers.includes(tier) && available.has(item.skill)),
    { provider: 'aiwg', skill: entry.skill },
  ].filter(item => {
    if (seen.has(item.skill)) return false;
    seen.add(item.skill);
    return true;
  }).map(item => ({
    capability, tier, provider: item.provider, skill: item.skill,
    reason: item.provider === 'aiwg' ? 'bundled-default' : 'callable-provider',
  }));
}

export function resolveImplementation(capability, { tier = 'quick', callableSkills = [] } = {}) {
  return candidates(capability, tier, callableSkills)[0] ?? null;
}

// Hosts may signal this only when the selected skill could not start; never after partial execution.
export class ImplementationUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImplementationUnavailableError';
    this.code = 'UX_IMPLEMENTATION_UNAVAILABLE';
  }
}

function validateInput(input) {
  if (!input || !nonempty(input.brief) || !nonempty(input.artifact_path)
      || !input.context || typeof input.context !== 'object' || Array.isArray(input.context)) {
    throw new Error('UX input requires brief, context object and artifact_path');
  }
}

function validateResult(result, input) {
  if (!result || !nonempty(result.summary) || result.artifact_path !== input.artifact_path
      || !Array.isArray(result.evidence) || !result.evidence.every(nonempty)
      || !Array.isArray(result.gaps) || !result.gaps.every(nonempty)) {
    throw new Error('UX result requires summary, matching artifact_path, evidence and gaps lists');
  }
}

export async function runCapability(capability, input, host) {
  validateInput(input);
  if (typeof host?.invokeSkill !== 'function') throw new Error('Host invokeSkill hook required');
  const options = candidates(capability, input.tier, host.callableSkills ?? []);
  if (!options.length) throw new Error(`No UX implementation for ${capability}`);
  const attempts = [];
  for (const implementation of options) {
    let result;
    try {
      // Supply a private input copy: an unavailable provider must not change the fallback's brief.
      result = await host.invokeSkill(implementation.skill, structuredClone(input), implementation);
    } catch (error) {
      if (error?.code !== 'UX_IMPLEMENTATION_UNAVAILABLE') throw error;
      attempts.push({ ...implementation, status: 'unavailable', detail: error.message });
      continue;
    }
    validateResult(result, input);
    attempts.push({ ...implementation, status: 'executed' });
    return { capability, tier: input.tier, status: 'executed', implementation, attempts, result };
  }
  throw new Error(`All UX implementations unavailable for ${capability}: ${attempts.map(item => item.skill).join(', ')}`);
}
