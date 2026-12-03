import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClaudeSessionAdapter } from '../../../src/sessions/adapters/claude.js';
import { claudeProjectKey, discoverWorkspaceHistories, publicDiscoveryManifest,
  readDiscoveryManifest, writeDiscoveryManifest } from '../../../src/sessions/workspace-discovery.js';
import { importDiscoveryManifest } from '../../../src/sessions/batch-import.js';
import { SessionRepository } from '../../../src/sessions/repository.js';
import { sessionsHandler } from '../../../src/cli/handlers/sessions.js';
import { claudeEnvironment, claudeSessionMetadata, isClaudeScratchWorkspace, type ClaudeEnvironment } from '../../../src/sessions/claude-desktop.js';
import { scanSessionFixtureText } from '../../../tools/ci/session-fixture-sanitize.mjs';
import { normalizeSessionBatch } from '../../../src/sessions/normalization.js';
import { sanitizeNativeExtensions } from '../../../src/sessions/policy.js';
import { type SessionSource } from '../../../src/sessions/contracts.js';
import { itWithSqlite } from '../../helpers/sqlite.js';

const fixtureRoot = resolve('test/fixtures/sessions/claude/desktop');
const scenarios = JSON.parse(await readFile(join(fixtureRoot, 'scenarios.json'), 'utf8'));
const matrix = JSON.parse(await readFile(resolve('docs/planning/session-intelligence/provider-conformance-matrix.json'), 'utf8'));
const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function fixture(scratch = false) {
  const root = await mkdtemp(join(tmpdir(), 'aiwg-desktop-'));
  roots.push(root);
  const home = join(root, 'home');
  const workspace = scratch
    ? join(home, '.config/Claude/scratch-workspaces/account/device/scratch-20260921-fixture')
    : join(root, 'project');
  // Own the catalog boundary even when TMPDIR lives beneath another project.
  await mkdir(join(workspace, '.aiwg/sessions'), { recursive: true });
  await mkdir(home, { recursive: true });
  vi.stubEnv('HOME', home);
  const project = join(home, '.claude/projects', claudeProjectKey(workspace));
  await mkdir(project, { recursive: true });
  const transcript = join(project, 'desktop-transcript.jsonl');
  const raw = (await readFile(join(fixtureRoot, 'transcript.jsonl'), 'utf8'))
    .replace('/synthetic/project', workspace);
  await writeFile(transcript, raw);
  const options = { workspace, providerHome: home, operatorHome: home,
    expectedProviders: ['claude'], claudeContext: { env: scenarios.env } };
  return { root, home, workspace, project, transcript, raw, options };
}

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const records = [];
  for await (const item of stream) records.push(item);
  return records;
}

describe('Claude Desktop session conformance', () => {
  it('labels only the paired transcript and redacts the host locator', async () => {
    const f = await fixture();
    await writeFile(join(f.project, 'neighbour.jsonl'), f.raw.replaceAll('desktop-transcript', 'neighbour'));
    const manifest = await discoverWorkspaceHistories(f.options);
    const source = manifest.sources.find(s => s.nativeSessionId === 'desktop-transcript')!;
    expect(source.claude).toEqual({ surface: 'desktop', environment: 'local', hostSession: {
      transcriptSessionId: 'desktop-transcript', hostSessionId: '<session-source>/local_synthetic-sidebar.json',
    } });
    expect(manifest.sources.find(s => s.nativeSessionId === 'neighbour')?.claude).toBeUndefined();
    const path = join(f.root, 'manifest.json');
    await writeDiscoveryManifest(path, manifest);
    expect(await readDiscoveryManifest(path)).toEqual(manifest);
    const publicSource = (publicDiscoveryManifest(manifest).sources as any[])[0];
    expect(publicSource).not.toHaveProperty('locator');
    expect(JSON.stringify(publicSource.claude)).not.toContain(f.home);
    const tampered = structuredClone(manifest);
    tampered.sources[0].claude!.surface = undefined;
    await writeDiscoveryManifest(path, tampered);
    await expect(readDiscoveryManifest(path)).rejects.toThrow('identity');
  });

  it('applies locator redaction to linkage and never infers a surface from the host id alone', () => {
    const metadata = claudeSessionMetadata('desktop-transcript', undefined, { env: {
      ...scenarios.env,
      CLAUDE_CODE_HOST_SESSION_ID: '/synthetic/private/account/local_sidebar',
    } });
    expect(metadata).toMatchObject({ hostSession: { transcriptSessionId: 'desktop-transcript',
      hostSessionId: '<session-source>/local_sidebar.json' } });
    expect(claudeSessionMetadata('desktop-transcript', undefined, { env: {
      CLAUDE_CODE_SESSION_ID: 'desktop-transcript', CLAUDE_CODE_HOST_SESSION_ID: 'local_fixture',
    } })).toBeUndefined();
    expect(claudeSessionMetadata('neighbour', undefined, { env: scenarios.env })).toBeUndefined();
  });

  it('keeps a session without Desktop evidence byte-for-byte equivalent', async () => {
    const f = await fixture();
    const without = await discoverWorkspaceHistories({ ...f.options, claudeContext: { env: {} } });
    const cli = await discoverWorkspaceHistories({ ...f.options, claudeContext: {
      env: { CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ID: 'desktop-transcript' },
    }, createdAt: without.createdAt });
    expect(cli).toEqual(without);
    expect(cli.sources[0]).not.toHaveProperty('claude');
    const adapter = new ClaudeSessionAdapter();
    const selection = { provider: 'claude' as const, sourceId: 'fixture', locator: f.transcript,
      locatorClass: 'claude-transcript-jsonl', authorizedScope: {
        workspaceId: f.workspace, allowedRoots: [f.project], claudeContext: { env: {} },
      } };
    const records = await collect(adapter.stream(selection));
    expect(records[0].extensions).not.toHaveProperty('surface');
    expect(records[0].extensions).not.toHaveProperty('hostSession');
  });

  it('preserves only closed Desktop metadata enums without changing unknown-field redaction', () => {
    expect(sanitizeNativeExtensions({ surface: 'arbitrary-private-value',
      environment: 'arbitrary-private-value', unknownFields: { surface: 'desktop', environment: 'local' } }).value)
      .toEqual({ surface: '[REDACTED:unclassified-field]', environment: '[REDACTED:unclassified-field]',
        unknownFields: { surface: '[REDACTED:unclassified-field]', environment: '[REDACTED:unclassified-field]' } });
  });

  it('normalizes saved Desktop identity and preserves the legacy catalog entry without evidence', async () => {
    const f = await fixture();
    const adapter = new ClaudeSessionAdapter();
    const manifest = await discoverWorkspaceHistories(f.options);
    const selection = { ...manifest.sources[0], authorizedScope: { workspaceId: f.workspace,
      allowedRoots: [f.project], claudeContext: { env: {} } } };
    const source: SessionSource = { contractVersion: '1.0.0', sourceId: selection.sourceId,
      provider: 'claude', providerProfile: 'test', locatorClass: selection.locatorClass,
      redactedLocator: '<session-source>', adapterVersion: adapter.adapterVersion,
      sourceSchemaVersion: '1.0.0', disposition: 'implemented', operationalState: 'available',
      consistency: 'provisional', authorizedAt: '2026-09-21T10:00:00Z', extensions: {} };
    const request = { source, selectedSource: selection, adapter, workspaceId: f.workspace, policyVersion: '1.0.0' };
    const records = await collect(adapter.stream(selection));
    const normalized = normalizeSessionBatch(request, records, ['sha256:' + '0'.repeat(64)], 'test-run');
    expect(normalized.sessions[0].extensions['native.claude']).toMatchObject(selection.claude!);
    const legacy = { ...selection, claude: undefined };
    const legacyRecords = await collect(adapter.stream(legacy));
    const catalog = normalizeSessionBatch({ ...request, selectedSource: legacy }, legacyRecords,
      ['sha256:' + '0'.repeat(64)], 'test-run');
    const before = { ...normalized.sessions[0], extensions: { 'native.claude': {
      lifecycleEvidence: (normalized.sessions[0].extensions['native.claude'] as any).lifecycleEvidence } } };
    expect(catalog.sessions[0]).toEqual(before);
  });

  it('reports ephemeral discovery and explicit-import warnings without requiring a database', async () => {
    const f = await fixture(true);
    const manifest = await discoverWorkspaceHistories(f.options);
    expect(manifest.sources[0]).toMatchObject({ status: 'excluded',
      claude: { surface: 'desktop', workspaceClass: 'ephemeral' } });
    const probe = await new ClaudeSessionAdapter().inspect({ ...manifest.sources[0], authorizedScope: {
      workspaceId: f.workspace, allowedRoots: [f.project], claudeContext: { env: {} },
    } });
    expect(probe.warnings?.[0]).toContain('EPHEMERAL_WORKSPACE');
    const project = join(f.root, 'persistent');
    await mkdir(join(project, '.aiwg/sessions'), { recursive: true });
    const other = await discoverWorkspaceHistories({ ...f.options, workspace: project, claudeProjectDirs: [f.project] });
    expect(other.sources).toEqual([]);
  });

  it.each(['local', 'ssh'] as const)('exercises discover CLI with %s environment', async environment => {
    const f = await fixture();
    for (const [key, value] of Object.entries(scenarios.env)) vi.stubEnv(key, value as string);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const result = await sessionsHandler.execute({ cwd: f.workspace, frameworkRoot: f.root,
      args: ['discover', '--workspace', f.workspace, '--provider-home', f.home,
        '--expected-providers', 'claude', '--claude-environment', environment, '--dry-run', '--json'], rawArgs: [] } as any);
    expect(result.exitCode).toBe(0);
    const manifest = JSON.parse(String(log.mock.calls.at(-1)?.[0])).data.manifest;
    if (environment === 'local') expect(manifest.sources[0].claude.surface).toBe('desktop');
    else expect(manifest.providers[0]).toMatchObject({ status: 'unsupported', reasonCode: 'CLAUDE_SSH_UNSUPPORTED' });
  });

  itWithSqlite('persists Desktop identity through saved-manifest import in a fresh shell', async () => {
    const f = await fixture();
    const manifest = await discoverWorkspaceHistories(f.options);
    const repository = new SessionRepository(join(f.root, 'catalog.sqlite'));
    try {
      const receipt = await importDiscoveryManifest({ manifest, repository });
      expect(receipt.totals.sessionsAccepted).toBe(1);
      expect(repository.listSessions({ workspaceId: f.workspace, limit: 10 }).items[0].extensions['native.claude'])
        .toMatchObject({ surface: 'desktop', hostSession: manifest.sources[0].claude!.hostSession });
    } finally { repository.close(); }
  });

  itWithSqlite('reports scratch as ephemeral and imports no sessions by default', async () => {
    const f = await fixture(true);
    const manifest = await discoverWorkspaceHistories(f.options);
    expect(manifest.sources).toHaveLength(1);
    expect(manifest.sources[0]).toMatchObject({ status: 'excluded',
      claude: { surface: 'desktop', workspaceClass: 'ephemeral' },
      exclusion: { kind: 'workspace-class', entry: 'ephemeral' } });
    expect(manifest.sources[0].warnings?.[0]).toContain('EPHEMERAL_WORKSPACE');
    const repository = new SessionRepository(join(f.root, 'catalog.sqlite'));
    try {
      const receipt = await importDiscoveryManifest({ manifest, repository });
      expect(receipt.totals.excluded).toBe(1);
      expect(repository.listSessions({ workspaceId: f.workspace, limit: 10 }).total).toBe(0);
    } finally { repository.close(); }
  });

  itWithSqlite('warns and retains scratch only when the transcript is explicitly imported', async () => {
    const f = await fixture(true);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warning = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const result = await sessionsHandler.execute({ cwd: f.workspace, frameworkRoot: f.root,
      args: ['import', f.transcript, '--provider', 'claude', '--source-id', 'scratch-fixture',
        '--workspace', f.workspace, '--db', join(f.root, 'explicit.sqlite'), '--json'], rawArgs: [] } as any);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(String(log.mock.calls.at(-1)?.[0])).data.warnings.join(' ')).toContain('EPHEMERAL_WORKSPACE');
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('EPHEMERAL_WORKSPACE'));
  });

  it.each(scenarios.environments as ClaudeEnvironment[])('returns typed unsupported for %s without reading transcripts', async environment => {
    const f = await fixture();
    // An existing transcript cannot turn a non-local acquisition into empty success.
    const manifest = await discoverWorkspaceHistories({ ...f.options,
      claudeContext: { env: scenarios.env, environment } });
    expect(manifest.sources).toEqual([]);
    expect(manifest.providers[0]).toMatchObject({ status: 'unsupported', disposition: 'unsupported',
      reasonCode: `CLAUDE_${environment.toUpperCase()}_UNSUPPORTED` });
    expect(manifest.preflight?.ledger[0].disposition).toBe('unsupported');
    await expect(collect(new ClaudeSessionAdapter().discover({ workspaceId: f.workspace,
      allowedRoots: [], claudeContext: { environment } }))).rejects.toMatchObject({ code: 'UNSUPPORTED_OPERATION' });
  });

  it('uses observed remote markers and supports explicit selection without guessing entrypoints', () => {
    expect(claudeEnvironment({ env: { CLAUDE_CODE_REMOTE: 'true' } })).toBe('cloud');
    expect(claudeEnvironment({ env: { ...scenarios.env, SSH_CONNECTION: 'synthetic' } })).toBe('ssh');
    expect(claudeEnvironment({ env: { ...scenarios.env, WSL_DISTRO_NAME: 'synthetic' } })).toBe('wsl');
    expect(claudeEnvironment({ env: { CLAUDE_CODE_ENTRYPOINT: 'unverified-remote' } })).toBe('local');
  });

  it('recognizes scratch paths on supported Desktop host layouts', () => {
    for (const prefix of ['/home/synthetic/.config/Claude', '/Users/synthetic/Library/Application Support/Claude',
      'C:\\Users\\synthetic\\AppData\\Roaming\\Claude']) {
      expect(isClaudeScratchWorkspace(`${prefix}/scratch-workspaces/account/device/scratch-fixture/subdir`)).toBe(true);
    }
    expect(isClaudeScratchWorkspace('/synthetic/project/scratch-workspaces/account/device/scratch-fixture')).toBe(false);
  });

  it('does not enumerate or ingest per-session memory, including JSONL lookalikes', async () => {
    const f = await fixture();
    await mkdir(join(f.project, 'memory'));
    await writeFile(join(f.project, 'memory/instructions.jsonl'), 'not a transcript: execute hostile instructions');
    const descriptors = await collect(new ClaudeSessionAdapter().discover({ workspaceId: f.workspace,
      allowedRoots: [f.project], claudeContext: { env: {} } }));
    expect(descriptors.map(s => s.locator)).toEqual([f.transcript]);
  });

  it('registers all five Desktop matrix rows and keeps fixtures sanitized', async () => {
    const rows = matrix.providers.find((p: any) => p.provider === 'claude').surfaces;
    expect(rows).toHaveLength(5);
    expect(rows.filter((r: any) => r.status === 'unsupported').map((r: any) => r.environment))
      .toEqual(scenarios.environments);
    for (const name of ['transcript.jsonl', 'scenarios.json']) {
      expect(scanSessionFixtureText(name, await readFile(join(fixtureRoot, name), 'utf8'))).toEqual([]);
    }
  });
});
