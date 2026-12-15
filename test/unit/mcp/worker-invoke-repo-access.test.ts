// Exercise the worker tool's real repo-access preflight without launching a worker.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { registerWorkerInvokeToolset } from '../../../src/mcp/tools/worker-invoke.mjs';
import * as repoAccess from '../../../src/policy/repo-access.js';
import { repoAccessWorktree } from '../../helpers/repo-access-worktree.js';

let root: string;
let repo: string;
let work: string;
beforeEach(async () => {
  vi.stubEnv('AIWG_WORKSPACE', ''); vi.stubEnv('AIWG_ARTIFACTS_PATH', '');
  root = await mkdtemp(join(tmpdir(), 'worker-repo-access-'));
  repo = join(root, 'repos/aiwg'); work = join(root, 'workers/worker');
  repoAccessWorktree(repo, work);
});
afterEach(async () => { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

async function preflight() {
  const brief = join(work, 'brief.md'); await writeFile(brief, 'synthetic brief');
  const load = vi.fn(async () => { throw new Error('fixture reached worker input loading'); });
  const tools = new Map<string, any>();
  await registerWorkerInvokeToolset({ registerTool(name: string, _config: any, handler: any) { tools.set(name, handler); } }, {
    projectRoot: root, repoAccess, workerWorktreesRoot: join(root, 'workers'),
    listWorktrees: async () => [], loadWorkerInputs: load,
  });
  const result = await tools.get('worker-invoke')({ operation: 'run', request_id: 'repo-access', role: 'coding',
    task: 'implementation', group: 'workers', brief, workdir: work, final_output: join(work, 'final.json'), transport: 'shell' });
  return { result: JSON.stringify(result), load };
}

describe('worker-invoke linked repository preflight (#5038, #5039)', () => {
  it.each(['canonical', 'itops'])('inherits access from the %s manifest before loading worker inputs', async source => {
    if (source === 'itops') await cp(resolve('test/fixtures/repo-access/itops-spec'), root, { recursive: true });
    else {
      await mkdir(join(root, '.aiwg'));
      await writeFile(join(root, '.aiwg/aiwg.config'), JSON.stringify({ repos: [{ name: 'aiwg', path: 'repos/aiwg', allowed: ['read', 'write'] }] }));
    }
    const { result, load } = await preflight();
    expect(load).toHaveBeenCalledOnce();
    expect(result).toContain('fixture reached worker input loading');
    expect(result).not.toContain('repo-access denies');
  });

  it.each(['none', 'read'])('honors the worktrees %s restriction in worker-invoke', async restriction => {
    await mkdir(join(root, '.aiwg'));
    await writeFile(join(root, '.aiwg/aiwg.config'), JSON.stringify({ repos: [{
      name: 'aiwg', path: 'repos/aiwg', allowed: ['read', 'write'], worktrees: restriction === 'none' ? 'none' : ['read'],
    }] }));
    const { result, load } = await preflight();
    expect(load).not.toHaveBeenCalled();
    expect(result).toContain('repo-access denies');
  });
});
