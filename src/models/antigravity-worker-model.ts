// Shared by worker selection, dispatch rechecks and the installed agy renderer.
import { satisfies } from 'semver';

export const ANTIGRAVITY_SUPPORTED_VERSIONS = Object.freeze(['>=1.5.10 <1.7.0']);

/** Only observed Gemini families may be workers, even when agy lists other vendors. */
export function antigravityWorkerModel(model: string, effort: string | null, cliVersion?: string,
  inferenceProvider?: string): string | null {
  if (inferenceProvider && /(?:^|[-_:/.])(?:anthropic|claude)(?:$|[-_:/.])/i.test(inferenceProvider)) return null;
  if (cliVersion !== undefined && !satisfies(cliVersion, ANTIGRAVITY_SUPPORTED_VERSIONS[0])) return null;
  const legacy = cliVersion !== undefined && satisfies(cliVersion, '<1.6.0');
  const match = /^(gemini-4-(?:neon|hydrogen|argon|carbon)|gemini-helium)(?:-(low|medium|high|xhigh))?$/.exec(model);
  if (!match || !effort || !['low', 'medium', 'high', 'xhigh'].includes(effort)) return null;
  const [, family, suffix] = match;
  if (family === 'gemini-4-argon' && !legacy) return null;
  if (legacy && (family === 'gemini-4-carbon' || family === 'gemini-helium')) return null;
  // Reject invalid input pins as well as attempts to generate an unlisted ID.
  if (family === 'gemini-4-carbon' && (suffix === 'xhigh' || effort === 'xhigh')) return null;
  return `${family}-${effort}`;
}
