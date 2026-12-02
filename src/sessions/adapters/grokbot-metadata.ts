/** Read-only desktop labels for catalog-authorized conversations (#4596). */
import { opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { SessionContractError, type Session } from '../contracts.js';
import { authorizeSourceFile } from '../policy.js';
import { readBoundedJson } from '../readers.js';
import { classifyGrokbotBlobName, decodeGrokbotKey, encodeGrokbotKey } from './grokbot-locator.js';

const RosterSchema = z.object({
  schemaVersion: z.literal(1),
  value: z.object({ rows: z.array(z.unknown()) }),
});
const LabelSchema = z.object({
  id: z.string(), title: z.string().nullish(), name: z.string().nullish(),
});

export interface GrokbotSessionMetadata {
  displayName: string | null;
  rosterStatus: 'available' | 'missing' | 'malformed' | 'unavailable';
  replicaUpdatedAt: string;
  replicaUpdatedAtBasis: 'filesystem-mtime';
  catalogUpdatedAt: string | null;
}

export interface GrokbotMetadataMatch {
  session: Session;
  nativeMetadata: GrokbotSessionMetadata;
}

/**
 * Filenames select replicas already authorized by the workspace catalog.
 * Only their same-account rosters are opened. Replica content is never read;
 * freshness is the selected file's mtime, independent of catalog timestamps.
 * Metadata is projected, never persisted, and duplicate labels stay ambiguous.
 */
export async function readGrokbotSessionMetadata(
  root: string, sessions: readonly Session[],
): Promise<GrokbotMetadataMatch[]> {
  const selected = new Map<string, Session[]>();
  for (const session of sessions) {
    if (session.provider !== 'grokbot') continue;
    const group = selected.get(session.nativeSessionId) ?? [];
    group.push(session);
    selected.set(session.nativeSessionId, group);
  }
  if (!selected.size) return [];
  let directory;
  try { directory = await opendir(root); } catch { return []; }
  const matches: GrokbotMetadataMatch[] = [];
  const rosters = new Map<string, Awaited<ReturnType<typeof readRoster>>>();
  let count = 0;
  for await (const entry of directory) {
    // Bound work, never recurse or follow a symlink, and never open decoys.
    if (++count > 10_000) throw new SessionContractError('RESOURCE_LIMIT_EXCEEDED',
      'Grok Bot metadata lookup exceeded the authorized file limit');
    if (!entry.isFile()) continue;
    const classification = classifyGrokbotBlobName(entry.name);
    if (classification?.kind !== 'transcript-replica') continue;
    const authorized = selected.get(classification.conversationId);
    if (!authorized) continue;
    let replica;
    try {
      replica = await authorizeSourceFile({ selectedPath: join(root, entry.name), allowedRoots: [root] });
    } catch { continue; }
    const key = decodeGrokbotKey(entry.name.slice(0, -5))!;
    const rosterName = `${encodeGrokbotKey(key.replace(/transcript\.replicas\.[^.]+$/, 'roster.last-roster'))}.blob`;
    let roster = rosters.get(rosterName);
    if (!roster) {
      roster = await readRoster(root, rosterName);
      rosters.set(rosterName, roster);
    }
    // Parse only the allowlisted label fields of selected conversation rows.
    // Multiple rows for the same id are retained rather than guessed away.
    const rows = roster.rows.filter(row => typeof row === 'object' && row !== null
      && 'id' in row && row.id === classification.conversationId);
    const labels = rows.length ? rows.map(row => {
      const parsed = LabelSchema.safeParse(row);
      return parsed.success ? nonempty(parsed.data.title) ?? nonempty(parsed.data.name) : null;
    }) : [null];
    for (const session of authorized) {
      for (const displayName of labels) {
        matches.push({ session, nativeMetadata: {
          displayName, rosterStatus: roster.status,
          replicaUpdatedAt: new Date(replica.mtimeMs).toISOString(),
          replicaUpdatedAtBasis: 'filesystem-mtime', catalogUpdatedAt: session.updatedAt,
        } });
      }
    }
  }
  return matches.sort((a, b) => a.session.sessionId.localeCompare(b.session.sessionId));
}

async function readRoster(root: string, name: string): Promise<{
  status: GrokbotSessionMetadata['rosterStatus']; rows: unknown[];
}> {
  try {
    const { value } = await readBoundedJson({ selectedPath: join(root, name), allowedRoots: [root] }, {
      maxRecordBytes: 8 * 1024 * 1024, maxTotalBytes: 8 * 1024 * 1024,
    });
    const parsed = RosterSchema.safeParse(value);
    return parsed.success ? { status: 'available', rows: parsed.data.value.rows }
      : { status: 'malformed', rows: [] };
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    return { status: code === 'SCHEMA_DRIFT' ? 'malformed'
      : code === 'SOURCE_NOT_AUTHORIZED' ? 'missing' : 'unavailable', rows: [] };
  }
}

function nonempty(value: string | null | undefined): string | null {
  return value?.trim() || null;
}
