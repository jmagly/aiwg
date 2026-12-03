
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';
import * as fs from 'node:fs';

import path from 'node:path';
import { refreshIndexes } from '../../../src/artifacts/index-refresh.js';

import { discoverWorkspaceHistories, readDiscoveryManifest, writeDiscoveryManifest } from '../../../src/sessions/workspace-discovery.js';
import { inspectInstallation } from '../../../src/installation/manager.mjs';
import { SessionRepository } from '../../../src/sessions/repository.js';
import { IncrementalSessionImporter } from '../../../src/sessions/importer.js';
import { itWithSqlite } from '../../helpers/sqlite.js';

import { root, workspace, state, admitted, write, config, setupIndexRefresh, cleanupIndexRefresh } from './index-refresh-test-helpers.js';
beforeEach(() => setupIndexRefresh(vi));
afterEach(() => cleanupIndexRefresh(vi));

describe('index refresh', () => {
  itWithSqlite.each(['config', 'env', 'flag'] as const)('passes %s byte limits from index refresh to the importer', async origin => {
    const database = path.join(workspace, '.aiwg/sessions/catalog.sqlite');
    fs.mkdirSync(path.dirname(database), { recursive: true });
    new SessionRepository(database).close();
    const authorized = path.join(root, 'authorized');
    write(path.join(authorized, 'one.jsonl'), JSON.stringify({
      type: 'user', sessionId: 'one', cwd: workspace, message: { role: 'user', content: 'hello' },
    }) + '\n');
    const manifest = await discoverWorkspaceHistories({
      workspace, expectedProviders: ['claude'], authorizedRoots: { claude: [authorized] },
    });
    await writeDiscoveryManifest(path.join(workspace, '.aiwg/sessions/discovery-manifest.json'), manifest);
    write(path.join(workspace, '.aiwg/aiwg.config'), JSON.stringify({
      sessions: { import: { max_record_bytes: 4096, max_source_bytes: 8192 } },
    }));
    if (origin !== 'config') {
      vi.stubEnv('AIWG_SESSIONS_IMPORT_MAX_RECORD_BYTES', '2048');
      vi.stubEnv('AIWG_SESSIONS_IMPORT_MAX_SOURCE_BYTES', '4096');
    }
    const importer = vi.spyOn(IncrementalSessionImporter.prototype, 'import');
    const report = await refreshIndexes({ cwd: workspace, only: 'sessions',
      ...(origin === 'flag' ? { maxRecordBytes: '1024', maxSourceBytes: '0' } : {}),
    }, admitted);
    expect(report.status).toBe('ok');
    expect(importer).toHaveBeenCalledWith(expect.objectContaining({ limits: {
      maxRecordBytes: origin === 'config' ? 4096 : origin === 'env' ? 2048 : 1024,
      maxTotalBytes: origin === 'config' ? 8192 : origin === 'env' ? 4096 : 0,
      limitOrigins: { maxRecordBytes: origin, maxTotalBytes: origin },
    } }));
  });

  itWithSqlite('excludes previously rejected sources from refresh rejection totals and clears the checkpoint', async () => {
    const database = path.join(workspace, '.aiwg/sessions/catalog.sqlite');
    fs.mkdirSync(path.dirname(database), { recursive: true });
    new SessionRepository(database).close();
    const authorized = path.join(root, 'authorized');
    const ids = ['config-id', 'env-id', 'flag-one', 'flag-two'];
    for (const id of ids) write(path.join(authorized, `${id}.jsonl`), JSON.stringify({ type: 42, cwd: workspace, id }) + '\n');
    const manifest = await discoverWorkspaceHistories({
      workspace, expectedProviders: ['claude'], authorizedRoots: { claude: [authorized] },
    });
    await writeDiscoveryManifest(path.join(workspace, '.aiwg/sessions/discovery-manifest.json'), manifest);
    const rejected = await refreshIndexes({ cwd: workspace, only: 'sessions' }, admitted);
    expect(rejected.jobs[0].sessionImport?.totals).toMatchObject({ rejected: 4, excluded: 0 });
    write(path.join(workspace, '.aiwg/aiwg.config'), JSON.stringify({ sessions: { import: { exclude: ['config-id'] } } }));
    vi.stubEnv('AIWG_SESSIONS_IMPORT_EXCLUDE', 'env-id');
    for (const id of ids) write(path.join(authorized, `${id}.jsonl`), 'invalid synthetic data');
    const report = await refreshIndexes({ cwd: workspace, only: 'sessions',
      exclude: ['flag-one', path.join(authorized, 'flag-tw?.jsonl')],
    }, admitted);
    expect(report).toMatchObject({ status: 'ok', totals: { excluded: 4, errors: 0 } });
    expect(report.jobs[0].reason).toBeUndefined();
    expect(report.jobs[0].sessionImport).toMatchObject({ run: { status: 'complete' },
      totals: { excluded: 4, rejected: 0, pending: 0 } });
    expect(JSON.parse(JSON.stringify(report)).jobs[0].sessionImport.run.sources.every((source: any) => source.status === 'excluded')).toBe(true);
    expect(report.messages).toEqual([]);
    expect(fs.existsSync(path.join(state, 'index-refresh-checkpoint.json'))).toBe(false);
  });

  itWithSqlite('imports multiple configured manifests into the catalog and skips completed batches on the next refresh', async () => {
    const database = path.join(workspace, '.aiwg/sessions/catalog.sqlite');
    fs.mkdirSync(path.dirname(database), { recursive: true });
    new SessionRepository(database).close();
    const files = ['first.json', 'second.json'];
    for (const [index, file] of files.entries()) {
      const authorized = path.join(root, `authorized-${index}`);
      write(path.join(authorized, 'one.jsonl'), JSON.stringify({
        type: 'user', sessionId: `one-${index}`, cwd: workspace, message: { role: 'user', content: 'hello' },
      }) + '\n');
      const manifest = await discoverWorkspaceHistories({
        workspace, expectedProviders: ['claude'], authorizedRoots: { claude: [authorized] },
      });
      await writeDiscoveryManifest(path.join(workspace, file), manifest);
    }
    write(path.join(workspace, '.aiwg/aiwg.config'), JSON.stringify({ sessions: { discovery_manifests: files } }));
    const first = await refreshIndexes({ cwd: workspace, only: 'sessions' }, admitted);
    expect(first).toMatchObject({ status: 'ok', totals: { ok: 1, noManifest: 0, errors: 0 } });
    expect(first.jobs[0].sessionImport).toBeUndefined();
    expect(first.jobs[0].sessionImports).toHaveLength(2);
    for (const [index, receipt] of first.jobs[0].sessionImports!.entries()) {
      const manifest = await readDiscoveryManifest(path.join(workspace, files[index]));
      expect(receipt).toMatchObject({ run: { manifestId: manifest.manifestId, status: 'complete' },
        totals: { discovered: 1, accepted: 1, rejected: 0, pending: 0, sessionsAccepted: 1 } });
    }
    const repository = new SessionRepository(database);
    try {
      expect(repository.listSessions({ workspaceId: workspace, limit: 10 }).total).toBe(2);
    } finally { repository.close(); }
    const second = await refreshIndexes({ cwd: workspace, only: 'sessions' }, admitted);
    expect(second.jobs).toEqual([expect.objectContaining({ status: 'skipped', reason: 'unchanged', noManifest: 0 })]);
    expect(second.messages).toEqual([]);
    expect(fs.existsSync(path.join(workspace, '.aiwg/sessions/discovery-manifest.json'))).toBe(false);
  });

  itWithSqlite('reports all receipts from mixed complete and partial manifests and retries only unfinished batches', async () => {
    const database = path.join(workspace, '.aiwg/sessions/catalog.sqlite');
    fs.mkdirSync(path.dirname(database), { recursive: true });
    new SessionRepository(database).close();
    const files = ['first.json', 'second.json', 'third.json'];
    for (const [index, file] of files.entries()) {
      const authorized = path.join(root, `authorized-${index}`);
      write(path.join(authorized, 'valid.jsonl'), JSON.stringify({
        type: 'user', sessionId: `valid-${index}`, cwd: workspace, message: { role: 'user', content: 'hello' },
      }) + '\n');
      if (index < 2) write(path.join(authorized, 'invalid.jsonl'), JSON.stringify({ type: 42, cwd: workspace }) + '\n');
      const manifest = await discoverWorkspaceHistories({
        workspace, expectedProviders: ['claude'], authorizedRoots: { claude: [authorized] },
      });
      await writeDiscoveryManifest(path.join(workspace, file), manifest);
    }
    write(path.join(workspace, '.aiwg/aiwg.config'), JSON.stringify({ sessions: { discovery_manifests: files } }));
    const options = { cwd: workspace, only: 'sessions' as const };
    const first = await refreshIndexes(options, admitted);
    expect(first).toMatchObject({ status: 'partial', totals: { ok: 1, errors: 0, noManifest: 0 } });
    expect(first.jobs[0]).toMatchObject({ status: 'ok', reason: 'session import partial: 2 rejected, 0 pending' });
    expect(first.jobs[0].sessionImport).toBeUndefined();
    const receipts = first.jobs[0].sessionImports!;
    expect(JSON.parse(JSON.stringify(first)).jobs[0].sessionImports).toEqual(receipts);
    expect(receipts).toHaveLength(3);
    expect(receipts.map(receipt => receipt.run.status)).toEqual(['partial', 'partial', 'complete']);
    for (const [index, receipt] of receipts.entries()) {
      const manifest = await readDiscoveryManifest(path.join(workspace, files[index]));
      expect(receipt.run.manifestId).toBe(manifest.manifestId);
      expect(receipt.totals).toMatchObject({ discovered: index < 2 ? 2 : 1, accepted: 1,
        rejected: index < 2 ? 1 : 0, pending: 0, sessionsAccepted: 1 });
      if (index < 2) expect(receipt.run.sources.find(source => source.status === 'rejected')).toMatchObject({
        errorCode: 'MALFORMED_SOURCE', detail: { issues: [{ path: 'type', code: 'invalid_type' }] },
      });
    }
    expect(process.exitCode ?? 0).toBe(0);
    const next = await refreshIndexes(options, admitted);
    expect(next).toMatchObject({ status: 'partial', totals: { ok: 1, errors: 0 } });
    expect(next.jobs[0].sessionImports?.map(receipt => receipt.run.manifestId))
      .toEqual(receipts.slice(0, 2).map(receipt => receipt.run.manifestId));
    expect(next.jobs[0].sessionImports?.every(receipt => receipt.run.sources
      .find(source => source.status === 'rejected')?.attempts === 2)).toBe(true);
    const repository = new SessionRepository(database);
    try {
      expect(repository.listSessions({ workspaceId: workspace, limit: 10 }).total).toBe(3);
    } finally { repository.close(); }
  });

  itWithSqlite('keeps missing-manifest warnings visible when resuming after another workspace fails', async () => {
    const other = path.join(root, 'zz-other');
    config(other);
    for (const ws of [workspace, other]) {
      const database = path.join(ws, '.aiwg/sessions/catalog.sqlite');
      fs.mkdirSync(path.dirname(database), { recursive: true });
      new SessionRepository(database).close();
    }
    write(path.join(other, '.aiwg/sessions/discovery-manifest.json'), '{}');
    await expect(refreshIndexes({ workspaces: [workspace, other], only: 'sessions' }, {
      ...admitted, afterJob: job => { if (job.status === 'error') throw new Error('simulated interruption'); },
    })).rejects.toThrow('simulated interruption');
    expect(JSON.parse(fs.readFileSync(path.join(state, 'index-refresh-checkpoint.json'), 'utf8')).completed).toEqual([]);
    for (let attempt = 0; attempt < 2; attempt++) {
      const report = await refreshIndexes({ workspaces: [workspace, other], only: 'sessions' }, admitted);
      expect(report).toMatchObject({ status: 'partial', totals: { noManifest: 1, errors: 1 } });
      expect(report.messages).toHaveLength(1);
      expect(report.messages[0]).toContain(`aiwg sessions discover --workspace '${workspace}'`);
      expect(report.jobs[0]).toMatchObject({ workspace, noManifest: 1, reason: 'no authorized discovery manifest' });
      expect(fs.existsSync(path.join(state, 'index-refresh-checkpoint.json'))).toBe(false);
    }
  });

  itWithSqlite('imports Claude sessions recorded under a logical path reached through a symlinked scan root', async () => {
    const tree = path.join(root, 'physical');
    const project = path.join(tree, 'project');
    config(project);
    const logicalTree = path.join(root, 'logical');
    fs.symlinkSync(tree, logicalTree, 'dir');
    const logicalProject = path.join(logicalTree, 'project');
    const home = path.join(root, 'provider-home');
    const projectKey = (ws: string) => ws.replace(/[^A-Za-z0-9-]/g, '-');
    for (const [id, cwd] of [['canonical', project], ['logical', logicalProject]]) {
      write(path.join(home, '.claude/projects', projectKey(cwd), `${id}.jsonl`), JSON.stringify({
        type: 'user', sessionId: id, uuid: `${id}-message`, cwd,
        message: { role: 'user', content: 'Synthetic request.' },
      }) + '\n');
    }
    const manifest = await discoverWorkspaceHistories({
      workspace: logicalProject, providerHome: home, expectedProviders: ['claude'],
    });
    expect(manifest.sources).toHaveLength(2);
    await writeDiscoveryManifest(path.join(project, '.aiwg/sessions/discovery-manifest.json'), manifest);
    const database = path.join(project, '.aiwg/sessions/catalog.sqlite');
    new SessionRepository(database).close();
    const options = { root: [tree, logicalTree], only: 'sessions' as const };
    const report = await refreshIndexes(options, admitted);
    expect(report.totals).toMatchObject({ jobs: 1, ok: 1, errors: 0 });
    expect(report.jobs[0].workspace).toBe(project);
    const repository = new SessionRepository(database);
    try {
      const imported = repository.listSessions({ workspaceId: project, limit: 20 });
      expect(imported.total).toBe(2);
      expect(imported.items.map(session => session.nativeSessionId).sort()).toEqual(['canonical', 'logical']);
    } finally { repository.close(); }
    await expect(refreshIndexes({ root: tree, only: 'sessions' }, {
      ...admitted, afterJob: () => { throw new Error('simulated interruption'); },
    })).rejects.toThrow('simulated interruption');
    // A completed job for the canonical route must not suppress a new logical route.
    expect((await refreshIndexes(options, admitted)).jobs[0].reason).toBe('unchanged');
  });

  itWithSqlite('reports rejected sources as partial without job errors and executes every job on the next run', async () => {
    fs.mkdirSync(path.join(workspace, '.aiwg/sessions'), { recursive: true });
    const repository = new SessionRepository(path.join(workspace, '.aiwg/sessions/catalog.sqlite'));
    repository.close();
    const authorized = path.join(root, 'authorized-claude');
    write(path.join(authorized, 'valid.jsonl'), JSON.stringify({ type: 'user', sessionId: 'valid', cwd: workspace,
      message: { role: 'user', content: 'hello' } }) + '\n');
    write(path.join(authorized, 'invalid.jsonl'), JSON.stringify({ type: 42, cwd: workspace }) + '\n');
    const manifest = await discoverWorkspaceHistories({
      workspace, expectedProviders: ['claude'], authorizedRoots: { claude: [authorized] },
    });
    await writeDiscoveryManifest(path.join(workspace, '.aiwg/sessions/discovery-manifest.json'), manifest);
    write(path.join(workspace, '.aiwg/.index/fortemi-core/project/manifest.json'), '{}');
    const other = path.join(root, 'other');
    config(other);
    write(path.join(other, '.aiwg/requirements/UC-001.md'), '# Other requirement\n');
    write(path.join(other, 'src/example.ts'), 'export const other = 1;\n');
    // The manifest ID covers the runtime identity. Record it first, as any earlier CLI use does,
    // so both refreshes resume the same batch whichever tests ran before this one.
    inspectInstallation({ actualRoot: process.cwd(), createIfMissing: true });
    const gate = vi.fn(admitted.gate);
    const options = { workspaces: [workspace, other] };
    const first = await refreshIndexes(options, { gate });
    expect(first).toMatchObject({ status: 'partial', totals: { errors: 0, ok: first.jobs.length } });
    const session = first.jobs.find(job => job.kind === 'sessions')!;
    expect(session).toMatchObject({ status: 'ok', sessionImport: {
      run: { status: 'partial' }, totals: { discovered: 2, rejected: 1, pending: 0, accepted: 1 },
    } });
    expect(session.error).toBeUndefined();
    expect(session.sessionImport?.run.sources.find(source => source.status === 'rejected')).toMatchObject({
      errorCode: 'MALFORMED_SOURCE', detail: { issues: [{ path: 'type', code: 'invalid_type' }] },
    });
    const checkpointPath = path.join(state, 'index-refresh-checkpoint.json');
    expect(fs.existsSync(checkpointPath)).toBe(false);
    gate.mockClear();
    const next = await refreshIndexes(options, { gate });
    expect(next).toMatchObject({ status: 'partial', totals: { errors: 0 } });
    expect(gate).toHaveBeenCalledTimes(next.jobs.length);
    expect(next.jobs.every(job => job.reason !== 'checkpoint')).toBe(true);
    expect(next.jobs.find(job => job.kind === 'sessions')?.sessionImport?.run.sources
      .find(source => source.status === 'rejected')?.attempts).toBe(2);
    expect(fs.existsSync(checkpointPath)).toBe(false);
  });
});
