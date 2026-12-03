// Desktop evidence is optional provenance, never authority to read sidecars or memory.
import { basename } from 'node:path';
import { detectClaudeSurface } from '../cli/provider-surface.js';
import { SessionContractError, type ProviderRecord } from './contracts.js';
import { streamJsonLines } from './readers.js';
import { redactSourceLocator } from './discovery.js';

export type ClaudeEnvironment = 'local' | 'cloud' | 'ssh' | 'wsl';
export interface ClaudeSessionMetadata {
  surface?: 'desktop';
  environment?: ClaudeEnvironment;
  workspaceClass?: 'ephemeral';
  hostSession?: { transcriptSessionId: string; hostSessionId: string };
}
export interface ClaudeSessionContext {
  env?: NodeJS.ProcessEnv;
  environment?: ClaudeEnvironment;
}
export const EPHEMERAL_SESSION_WARNING =
  'EPHEMERAL_WORKSPACE: Desktop scratch workspaces disappear with the session. Discovery excludes them; explicitly select a transcript with sessions import to retain it.';

export function isClaudeScratchWorkspace(path: string): boolean {
  return /(?:^|\/)(?:\.config\/Claude|Library\/Application Support\/Claude|AppData\/Roaming\/Claude)\/scratch-workspaces\/[^/]+\/[^/]+\/scratch-[^/]+(?:\/|$)/i
    .test(path.replaceAll('\\', '/'));
}

export function claudeEnvironment(context: ClaudeSessionContext = {}): ClaudeEnvironment {
  if (context.environment) return context.environment;
  const env = context.env ?? process.env;
  // Remote entrypoint spellings are unverified. Explicit selection is authoritative.
  if (env.CLAUDE_CODE_REMOTE === 'true' || env.CLAUDE_CODE_REMOTE === '1') return 'cloud';
  if (detectClaudeSurface(env) === 'desktop') {
    if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) return 'wsl';
    if (env.SSH_CONNECTION || env.SSH_CLIENT) return 'ssh';
  }
  return 'local';
}

export function claudeEnvironmentProblem(context: ClaudeSessionContext = {}) {
  const environment = claudeEnvironment(context);
  if (environment === 'local') return undefined;
  return {
    environment,
    reasonCode: `CLAUDE_${environment.toUpperCase()}_UNSUPPORTED`,
    remediation: 'Local discovery cannot acquire this environment. Explicitly select a sanitized transcript exported from the execution host; remote skills and memory are never read locally.',
  };
}

export function assertClaudeLocalDiscovery(context: ClaudeSessionContext = {}): void {
  const problem = claudeEnvironmentProblem(context);
  if (problem) throw new SessionContractError('UNSUPPORTED_OPERATION', `${problem.reasonCode}: ${problem.remediation}`);
}

/** Environment pairing labels exactly one transcript, never neighbouring sessions. */
export function claudeSessionMetadata(
  nativeSessionId: string, cwd?: string, context: ClaudeSessionContext = {},
): ClaudeSessionMetadata | undefined {
  const env = context.env ?? process.env;
  const metadata: ClaudeSessionMetadata = {};
  const current = env.CLAUDE_CODE_SESSION_ID === nativeSessionId;
  if (current && detectClaudeSurface(env) === 'desktop') metadata.surface = 'desktop';
  if (cwd && isClaudeScratchWorkspace(cwd)) {
    metadata.surface = 'desktop';
    metadata.workspaceClass = 'ephemeral';
  }
  if (current && metadata.surface === 'desktop' && env.CLAUDE_CODE_HOST_SESSION_ID) {
    metadata.hostSession = {
      transcriptSessionId: nativeSessionId,
      hostSessionId: redactSourceLocator(`${env.CLAUDE_CODE_HOST_SESSION_ID}.json`),
    };
  }
  if (metadata.surface) metadata.environment = claudeEnvironment(context);
  return Object.keys(metadata).length ? metadata : undefined;
}

export function claudeLocatorMetadata(locator: string, cwd: string, context?: ClaudeSessionContext) {
  return claudeSessionMetadata(basename(locator).replace(/\.(?:hooks?\.)?jsonl(?:\.[a-z0-9]+)?$/i, ''), cwd, context);
}

export function annotateClaudeRecord(
  record: ProviderRecord, cwd: unknown, context?: ClaudeSessionContext, saved?: ClaudeSessionMetadata,
): ProviderRecord {
  const metadata = claudeSessionMetadata(record.nativeSessionId, typeof cwd === 'string' ? cwd : undefined, context);
  // Saved pairing survives import from a different shell, only for its named identity.
  const applicable = saved?.hostSession && saved.hostSession.transcriptSessionId !== record.nativeSessionId
    ? undefined : saved;
  const combined = { ...applicable, ...metadata };
  return Object.keys(combined).length
    ? { ...record, extensions: { ...record.extensions, ...combined } } : record;
}

/** Bounded discovery evidence; sidecars, skills and memory stay outside the read set. */
export async function claudeSourceMetadata(locator: string, context?: ClaudeSessionContext) {
  let count = 0;
  for await (const { line } of streamJsonLines(locator, { end: 1024 * 1024 - 1 })) {
    if (++count > 50) break;
    let value;
    try { value = JSON.parse(line); } catch { continue; }
    if (value && typeof value.cwd === 'string') {
      return claudeLocatorMetadata(locator, value.cwd, context);
    }
  }
  return claudeLocatorMetadata(locator, '', context);
}

export function parseClaudeEnvironment(value?: string): ClaudeEnvironment | undefined {
  if (value === undefined) return undefined;
  if (['local', 'cloud', 'ssh', 'wsl'].includes(value)) return value as ClaudeEnvironment;
  throw new SessionContractError('INVALID_ARGUMENT', 'Claude environment must be local, cloud, ssh or wsl');
}
