import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readGrokbotSessionMetadata } from '../../../src/sessions/adapters/grokbot-metadata.js';
import { grokbotRosterFilename, grokbotTranscriptReplicaFilename } from '../../../src/sessions/adapters/grokbot-locator.js';
import type { Session } from '../../../src/sessions/contracts.js';

const opened = vi.hoisted(() => [] as string[]);
vi.mock('../../../src/sessions/readers.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../src/sessions/readers.js')>();
  return { ...actual, readBoundedJson: (...args: Parameters<typeof actual.readBoundedJson>) => {
    opened.push(args[0].selectedPath);
    return actual.readBoundedJson(...args);
  } };
});

const fixture = resolve('test/fixtures/sessions/grokbot/native');
const ids = JSON.parse(readFileSync(join(fixture, 'fixture-ids.json'), 'utf8'));
const complete = ids.conversations.complete as string;
const truncated = ids.conversations.truncated as string;
let root: string;
function session(nativeSessionId = complete): Session {
  return { provider: 'grokbot', nativeSessionId, sessionId: `session_${nativeSessionId}`,
    workspaceId: 'authorized', updatedAt: '2023-11-14T22:13:32.000Z' } as Session;
}
function roster(rows: unknown[], account = ids.account) {
  writeFileSync(join(root, grokbotRosterFilename(account)), JSON.stringify({ schemaVersion: 1, value: { rows } }));
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aiwg-grokbot-metadata-'));
  cpSync(fixture, root, { recursive: true });
  opened.length = 0;
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

it('projects the selected roster title and distinguishes file freshness from imported activity', async () => {
  const replica = join(root, grokbotTranscriptReplicaFilename(ids.account, complete));
  utimesSync(replica, new Date('2026-11-10T00:00:00Z'), new Date('2026-11-10T00:00:00Z'));
  roster([
    { id: complete, title: ' Release planning ', name: 'Old label', description: 'PRIVATE DESCRIPTION', lastMessageId: 'PRIVATE MESSAGE' },
    { id: truncated, title: 'UNSELECTED LABEL', cachedContent: 'PRIVATE CACHE' },
  ]);
  const result = await readGrokbotSessionMetadata(root, [session()]);
  expect(result).toMatchObject([{ session: session(), nativeMetadata: {
    displayName: 'Release planning', rosterStatus: 'available',
    replicaUpdatedAt: '2026-11-10T00:00:00.000Z', replicaUpdatedAtBasis: 'filesystem-mtime',
    catalogUpdatedAt: session().updatedAt,
  } }]);
  expect(JSON.stringify(result)).not.toMatch(/PRIVATE|UNSELECTED|Old label/);
  expect(opened).toEqual([join(root, grokbotRosterFilename(ids.account))]);
});

it.each(['', '  ', null, undefined])('falls back to the name for an empty title %j', async title => {
  roster([{ id: complete, title, name: 'Desktop name' }]);
  expect((await readGrokbotSessionMetadata(root, [session()]))[0].nativeMetadata.displayName).toBe('Desktop name');
});

it('retains duplicate display names and duplicate selected rows for ambiguity detection', async () => {
  roster([{ id: complete, title: 'Same' }, { id: truncated, title: 'Same' }, { id: complete, title: 'Same' }]);
  const matches = await readGrokbotSessionMetadata(root, [session(), session(truncated)]);
  expect(matches).toHaveLength(3);
  expect(matches.every(match => match.nativeMetadata.displayName === 'Same')).toBe(true);
});

it('ignores unrelated accounts, unselected conversations and symlink replicas before opening content', async () => {
  const unrelated = join(root, grokbotRosterFilename('other-account'));
  writeFileSync(unrelated, 'not-json UNRELATED ACCOUNT');
  writeFileSync(join(root, grokbotTranscriptReplicaFilename('other-account', truncated)), '{}');
  expect(await readGrokbotSessionMetadata(root, [session()])).toHaveLength(1);
  expect(opened).toEqual([join(root, grokbotRosterFilename(ids.account))]);
  opened.length = 0;
  const selected = join(root, grokbotTranscriptReplicaFilename(ids.account, complete));
  rmSync(selected);
  symlinkSync(join(fixture, grokbotTranscriptReplicaFilename(ids.account, complete)), selected);
  expect(await readGrokbotSessionMetadata(root, [session()])).toEqual([]);
  expect(opened).toEqual([]);
});

it.each(['missing', 'malformed', 'unknown-major', 'symlink'])('leaves native identity available with a %s roster', async mode => {
  const path = join(root, grokbotRosterFilename(ids.account));
  if (mode === 'missing' || mode === 'symlink') rmSync(path);
  if (mode === 'malformed') writeFileSync(path, '{BROKEN PRIVATE DATA');
  if (mode === 'unknown-major') writeFileSync(path, JSON.stringify({ schemaVersion: 2, value: { rows: [] } }));
  if (mode === 'symlink') symlinkSync(join(fixture, grokbotRosterFilename(ids.account)), path);
  const matches = await readGrokbotSessionMetadata(root, [session()]);
  expect(matches).toHaveLength(1);
  expect(matches[0].nativeMetadata).toMatchObject({ displayName: null,
    rosterStatus: mode === 'unknown-major' ? 'malformed' : mode === 'symlink' ? 'unavailable' : mode });
  expect(matches[0].session.nativeSessionId).toBe(complete);
  expect(JSON.stringify(matches)).not.toContain('PRIVATE');
});

it('does not probe a store without authorized Grok Bot sessions', async () => {
  expect(await readGrokbotSessionMetadata(root, [])).toEqual([]);
  expect(opened).toEqual([]);
});
