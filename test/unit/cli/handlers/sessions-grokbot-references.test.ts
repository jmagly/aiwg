import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sessionsHandler } from '../../../../src/cli/handlers/sessions.js';
import { SessionRepository } from '../../../../src/sessions/repository.js';
import { grokbotRosterFilename, grokbotTranscriptReplicaFilename } from '../../../../src/sessions/adapters/grokbot-locator.js';
import { describeWithSqlite } from '../../../helpers/sqlite.js';

const fixture = resolve('test/fixtures/sessions/grokbot/native');
const ids = JSON.parse(readFileSync(join(fixture, 'fixture-ids.json'), 'utf8'));
const complete = ids.conversations.complete as string;
const truncated = ids.conversations.truncated as string;
let root: string;
let store: string;
let database: string;
let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aiwg-grokbot-references-'));
  mkdirSync(join(root, 'home'));
  vi.stubEnv('HOME', join(root, 'home'));
  vi.stubEnv('AIWG_SESSIONS_HOST_CATALOG', join(root, 'host.sqlite'));
  store = join(root, 'store');
  cpSync(fixture, store, { recursive: true });
  database = join(root, 'catalog.sqlite');
  log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

async function run(args: string[], workspace = 'authorized') {
  const result = await sessionsHandler.execute({ cwd: root, frameworkRoot: process.cwd(), rawArgs: [],
    args: [...args, '--workspace', workspace, '--db', database, '--json'] });
  return { ...result, ...JSON.parse(String(log.mock.calls.at(-1)?.[0])) };
}
async function importReplica(id = complete, workspace = 'authorized', sourceId = id) {
  const result = await run(['import', join(store, grokbotTranscriptReplicaFilename(ids.account, id)),
    '--provider', 'grokbot', '--source-id', sourceId], workspace);
  expect(result.exitCode).toBe(0);
  return result;
}
function roster(rows: unknown[]) {
  writeFileSync(join(store, grokbotRosterFilename(ids.account)), JSON.stringify({ schemaVersion: 1, value: { rows } }));
}

describeWithSqlite('Grok Bot session references across commands', () => {
  it('scans equivalent evidence for internal, native and unique prefix identifiers', async () => {
    await importReplica();
    const shown = await run(['show', complete]);
    const internal = shown.data.session.sessionId;
    const results = [];
    for (const reference of [internal, complete, complete.slice(0, -1), internal.slice(0, -1)]) {
      const result = await run(['extract', reference, '--dry-run']);
      expect(result.exitCode).toBe(0);
      results.push(result.data);
    }
    expect(results.every(result => JSON.stringify(result) === JSON.stringify(results[0]))).toBe(true);
    expect(results[0].scan).toMatchObject({ complete: true, documentsScanned: 11 });
  });

  it('uses exact display labels with title precedence and name fallback without persisting metadata', async () => {
    await importReplica();
    await importReplica(truncated);
    roster([{ id: complete, title: 'Release planning', name: 'Old name', description: 'PRIVATE DESCRIPTION' },
      { id: truncated, title: '', name: 'Fallback name', cachedMessage: 'PRIVATE CACHE' },
      { id: 'unselected', title: 'UNSELECTED TITLE' }]);
    const replica = join(store, grokbotTranscriptReplicaFilename(ids.account, complete));
    utimesSync(replica, new Date('2026-11-10'), new Date('2026-11-10'));
    const before = readFileSync(database);
    const named = await run(['show', 'Release planning', '--grokbot-root', store]);
    expect(named.exitCode).toBe(0);
    expect(named.data.session).toMatchObject({ nativeSessionId: complete, title: 'Release planning' });
    expect(named.data.nativeMetadata).toMatchObject({ replicaUpdatedAt: '2026-11-10T00:00:00.000Z',
      catalogUpdatedAt: named.data.session.updatedAt });
    expect(named.data.nativeMetadata.replicaUpdatedAt).not.toBe(named.data.nativeMetadata.catalogUpdatedAt);
    expect(JSON.stringify(named)).not.toMatch(/PRIVATE|UNSELECTED|Old name/);
    expect((await run(['show', 'Fallback name', '--grokbot-root', store])).data.session.nativeSessionId).toBe(truncated);
    expect((await run(['show', 'Old name', '--grokbot-root', store])).error.code).toBe('SESSION_NOT_FOUND');
    expect((await run(['show', 'Release planning'])).error.code).toBe('SESSION_NOT_FOUND');
    expect(readFileSync(database)).toEqual(before);
    expect((await run(['show', complete])).data.session.title ?? null).toBeNull();
    const native = await run(['extract', complete, '--dry-run']);
    const byName = await run(['extract', 'Release planning', '--grokbot-root', store, '--dry-run']);
    expect(byName.data).toEqual(native.data);
  });

  it('limits name candidates to the workspace and reports ambiguity without guessing', async () => {
    await importReplica();
    await importReplica(truncated, 'elsewhere');
    roster([{ id: complete, title: 'Same' }, { id: truncated, title: 'Same', description: 'PRIVATE OTHER WORKSPACE' }]);
    expect((await run(['show', 'Same', '--grokbot-root', store])).data.session.nativeSessionId).toBe(complete);
    await importReplica(truncated, 'authorized', 'authorized-truncated');
    const ambiguous = await run(['extract', 'Same', '--grokbot-root', store, '--dry-run']);
    expect(ambiguous).toMatchObject({ exitCode: 2, error: { code: 'SESSION_AMBIGUOUS' } });
    expect(ambiguous.error.details.candidates).toHaveLength(2);
    expect(ambiguous.error.details.candidates.every((item: { workspaceId: string }) => item.workspaceId === 'authorized')).toBe(true);
    expect(JSON.stringify(ambiguous)).not.toMatch(/PRIVATE|elsewhere/);
    expect((await run(['extract', complete.slice(0, -1), '--dry-run'])).error.code).toBe('SESSION_AMBIGUOUS');
    expect((await run(['extract', complete, '--dry-run'], 'empty')).error.code).toBe('SESSION_NOT_FOUND');
    expect((await run(['extract', 'missing', '--dry-run'])).error.code).toBe('SESSION_NOT_FOUND');
  });

  it.each(['missing', 'malformed'])('keeps native ID lookup and extraction with a %s roster', async mode => {
    await importReplica();
    const path = join(store, grokbotRosterFilename(ids.account));
    if (mode === 'missing') rmSync(path); else writeFileSync(path, '{PRIVATE MALFORMED');
    const shown = await run(['show', complete, '--grokbot-root', store]);
    expect(shown.exitCode).toBe(0);
    expect(shown.data.nativeMetadata.rosterStatus).toBe(mode);
    expect((await run(['extract', complete, '--grokbot-root', store, '--dry-run'])).exitCode).toBe(0);
  });

  it('rejects duplicate native IDs without including another workspace in candidates', async () => {
    await importReplica();
    await importReplica(complete, 'authorized', 'duplicate-source');
    await importReplica(complete, 'elsewhere', 'outside-source');
    const result = await run(['extract', complete, '--dry-run']);
    expect(result).toMatchObject({ exitCode: 2, error: { code: 'SESSION_AMBIGUOUS' } });
    expect(result.error.details.candidates).toHaveLength(2);
    expect(JSON.stringify(result)).not.toContain('elsewhere');
  });

  it('keeps IDs usable when duplicate roster rows make display-name metadata ambiguous', async () => {
    await importReplica();
    roster([{ id: complete, title: 'Same' }, { id: complete, title: 'Same' }]);
    const flags = ['--grokbot-root', store];
    expect((await run(['show', complete, ...flags])).exitCode).toBe(0);
    expect((await run(['extract', complete, '--dry-run', ...flags])).exitCode).toBe(0);
    expect((await run(['show', 'Same', ...flags])).error.code).toBe('SESSION_AMBIGUOUS');
  });

  it('resolves the same identifiers for tag, analytics, forensics, export, delete, restore and purge', async () => {
    await importReplica();
    const internal = (await run(['show', complete])).data.session.sessionId;
    const flags = ['--grokbot-root', store];
    expect((await run(['tag', 'Release planning', 'release', ...flags])).data.sessionId).toBe(internal);
    for (const reference of [complete, 'Release planning']) {
      const analytics = await run(['analytics', 'summary', '--session', reference, ...flags]);
      expect(analytics.exitCode).toBe(0);
      expect(analytics.data.summary.totals.sessions).toBe(1);
      expect(analytics.data.summary.totals.facts).toBeGreaterThan(0);
      const forensic = await run(['forensics', 'timeline', reference, '--authorize-forensics', ...flags]);
      expect(forensic.exitCode).toBe(0);
      expect(forensic.data.items.length).toBeGreaterThan(0);
      expect([...new Set(forensic.data.items.map((item: { sessionId: string }) => item.sessionId))]).toEqual([internal]);
      const plan = await run(['export', 'plan', reference, '--out', join(root, 'plan.json'), ...flags]);
      expect(plan.exitCode, JSON.stringify(plan)).toBe(0);
      expect(plan.data.sessions).toEqual([internal]);
      expect((await run(['delete', reference, '--confirm', ...flags])).data.sessionId).toBe(internal);
      expect((await run(['restore', reference, ...flags])).data.sessionId).toBe(internal);
    }
    expect((await run(['purge', complete])).exitCode).toBe(0);
    const repository = new SessionRepository(database);
    try { expect(repository.getSession(internal, 'authorized')).not.toBeNull(); }
    finally { repository.close(); }
  });

  it('documents extraction identifiers and explicit display-name authorization', async () => {
    const help = await run(['--help']);
    expect(help.data.usage).toMatch(/Session identifiers.*extract/);
    expect(help.data.usage).toContain('provider-native IDs');
    expect(help.data.usage).toContain('display names require --grokbot-root');
  });

  it('uses workspace-scoped display names for tail, including ambiguity diagnostics', async () => {
    await importReplica();
    const input = join(store, grokbotTranscriptReplicaFilename(ids.account, complete));
    const flags = ['--grokbot-root', store, '--input', input];
    expect((await run(['tail', 'Release planning', ...flags])).exitCode).toBe(0);
    await importReplica(truncated);
    roster([{ id: complete, title: 'Same' }, { id: truncated, title: 'Same' }]);
    const result = await run(['tail', 'Same', ...flags]);
    expect(result).toMatchObject({ exitCode: 2, error: { code: 'SESSION_AMBIGUOUS' } });
    expect(result.error.details.candidates).toHaveLength(2);
    expect(result.error.details.candidates.every((item: { workspaceId: string }) => item.workspaceId === 'authorized')).toBe(true);
  });
});
