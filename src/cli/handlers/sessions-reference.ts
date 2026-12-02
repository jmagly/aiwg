/** Shared catalog reference resolution for every session-selecting verb. */
import type { Session } from '../../sessions/contracts.js';
import { resolve } from 'node:path';
import type { HandlerContext } from './types.js';
import type { ParsedArgs } from './sessions.js';
import type { SessionRepository } from '../../sessions/repository.js';
import { readGrokbotSessionMetadata, type GrokbotSessionMetadata } from '../../sessions/adapters/grokbot-metadata.js';

export class SessionReferenceError extends Error {
  constructor(
    readonly code: string, message: string, readonly exitCode: number, readonly details?: unknown,
  ) { super(message); }
}

export interface SessionReferenceMatch {
  session: Session;
  nativeMetadata?: GrokbotSessionMetadata;
}

interface ReferenceOptions {
  workspaceId?: string;
  /** Name lookup always requires an authorized workspace, even for catalog-wide show. */
  nameWorkspaceId?: string;
  grokbotRoot?: string;
  includeTombstoned?: boolean;
  provider?: string;
  authorizedSessionIds?: ReadonlySet<string>;
}

export function sessionReferenceOptions(ctx: HandlerContext, args: ParsedArgs, workspaceId?: string): ReferenceOptions {
  return { workspaceId, grokbotRoot: args.values.has('--grokbot-root')
    ? resolve(ctx.cwd, args.values.get('--grokbot-root')!) : undefined };
}

export function selectOptionalSessionReference(matches: SessionReferenceMatch[], reference: string): Session | null {
  return matches.length ? selectSessionReference(matches, reference).session : null;
}

export async function findSessionReferences(
  repository: SessionRepository, reference: string, options: ReferenceOptions,
): Promise<SessionReferenceMatch[]> {
  const eligible = (sessions: Session[]) => sessions.filter(session => (!options.provider
    || session.provider === options.provider)
    && (!options.authorizedSessionIds || options.authorizedSessionIds.has(session.sessionId)));
  const matches = eligible(repository.findSessionsByReference(
    reference, options.workspaceId, options.includeTombstoned,
  ));
  const nameWorkspace = options.nameWorkspaceId ?? options.workspaceId;
  if (!options.grokbotRoot || !nameWorkspace) return matches.map(session => ({ session }));
  // IDs retain precedence. An explicit store root adds labels/freshness only
  // for the authorized workspace, never to another catalog workspace's rows.
  const sessions = matches.length ? matches.filter(session => session.workspaceId === nameWorkspace)
    : eligible(repository.findSessionsByReference('', nameWorkspace, options.includeTombstoned));
  const metadata = await readGrokbotSessionMetadata(options.grokbotRoot, sessions);
  if (!matches.length) return metadata.filter(match => match.nativeMetadata.displayName === reference);
  return matches.map(session => {
    const selected = metadata.filter(match => match.session.sessionId === session.sessionId);
    // Roster ambiguity must never make an otherwise unique ID unusable.
    // Leave optional metadata absent when its provenance is not unique.
    return selected.length === 1 ? selected[0] : { session };
  });
}

export function selectSessionReference(
  matches: SessionReferenceMatch[], reference: string, catalogScope?: unknown,
): SessionReferenceMatch {
  if (matches.length > 1) {
    const candidates = matches.map(({ session, nativeMetadata }) => ({
      sessionId: session.sessionId, provider: session.provider, workspaceId: session.workspaceId,
      ...(nativeMetadata ? { nativeSessionId: session.nativeSessionId, ...nativeMetadata } : {}),
    }));
    throw new SessionReferenceError('SESSION_AMBIGUOUS',
      `session reference is ambiguous: ${reference}; candidates: ${candidates.map(session =>
        `${session.sessionId} (provider=${session.provider}, workspace=${JSON.stringify(session.workspaceId)})`).join(', ')}; select --workspace or use an internal session ID from sessions list`,
      2, { catalogScope, candidates });
  }
  if (!matches.length) {
    const hint = (catalogScope as { hint?: string } | undefined)?.hint;
    throw new SessionReferenceError('SESSION_NOT_FOUND',
      `session not found: ${reference}${hint ? `; ${hint}` : ''}`, 4, { catalogScope });
  }
  return matches[0];
}

export async function resolveSessionReference(
  repository: SessionRepository, reference: string, options: ReferenceOptions, catalogScope?: unknown,
): Promise<SessionReferenceMatch> {
  return selectSessionReference(await findSessionReferences(repository, reference, options), reference, catalogScope);
}
