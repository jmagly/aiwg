// Checks the shipped executable's startup and both routes with pipes and isolated HOME/state.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, writeFile, readdir, readFile, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { emptyConfig } from '../../../src/config/aiwg-config.js';
let root: string, project: string, env: NodeJS.ProcessEnv;
const executable = resolve('bin/aiwg.mjs');
async function snapshot(dir: string): Promise<unknown[]> {
  const rows: unknown[] = [];
  const walk = async (file: string) => {
    const s = await lstat(file);
    rows.push([file, s.mode, s.mtimeMs, s.size, s.isFile() ? createHash('sha256').update(await readFile(file)).digest('hex') : null]);
    if (s.isDirectory()) for (const name of (await readdir(file)).sort()) await walk(join(file, name));
  };
  await walk(dir); return rows;
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'aiwg-adoption-process-')); project = join(root, 'project');
  const home = join(root, 'home'), state = join(root, 'state');
  for (const dir of [join(project, '.aiwg'), home, state, join(root, 'config')]) await mkdir(dir, { recursive: true });
  await writeFile(join(project, '.aiwg/aiwg.config'), JSON.stringify(emptyConfig()));
  env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(root, 'config'), XDG_STATE_HOME: state,
    AIWG_CONFIG: join(root, 'config'), AIWG_HOME: resolve('.'), AIWG_ARTIFACTS_PATH: '', AIWG_PROJECT_ARTIFACTS_PATH: '', AIWG_PROJECT_AIWG_DIR: '',
    AIWG_TRACE_STARTUP: '1', NODE_OPTIONS: `--import=${pathToFileURL(resolve('test/fixtures/policy/adoption-no-network.mjs')).href}` };
  // Do not disable hooks, telemetry or notifier with test flags: the route must suppress them itself.
  for (const key of ['AIWG_CLI_DRY_RUN', 'AIWG_SKIP_ACTIVITY_LOG', 'AIWG_NO_UPDATE_CHECK', 'AIWG_INSTALL_ROOT']) delete env[key];
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
it.each(['config', 'steward'])('runs %s authorization adoption-plan without startup writes, prompts or notifier', async command => {
  const before = await snapshot(root);
  const result = await promisify(execFile)(process.execPath, [executable, command, 'authorization', 'adoption-plan', '--json'], {
    cwd: project, env, timeout: 20_000, maxBuffer: 1024 * 1024,
  });
  expect(JSON.parse(result.stdout)).toMatchObject({ grants: [], granted: false });
  expect(result.stderr).toContain('notifier:skip'); expect(result.stderr).not.toContain('ADOPTION_NETWORK_ATTEMPT'); expect(await snapshot(root)).toEqual(before);
});
it('exits nonzero for malformed policy without writing a partial plan', async () => {
  await writeFile(join(project, '.aiwg/aiwg.config'), '{'); const before = await snapshot(root);
  await expect(promisify(execFile)(process.execPath, [executable, 'config', 'authorization', 'adoption-plan', '--json'],
    { cwd: project, env, timeout: 20_000 })).rejects.toMatchObject({ code: 2, stdout: '' });
  expect(await snapshot(root)).toEqual(before);
});
