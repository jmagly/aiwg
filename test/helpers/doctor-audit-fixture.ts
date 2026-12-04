import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const repository = fileURLToPath(new URL('../../', import.meta.url));

/** Run the real doctor with private project and user state; no provider probes. */
export function doctorAuditFixture() {
  const root = mkdtempSync(join(tmpdir(), 'aiwg-doctor-audit-'));
  const project = join(root, 'project');
  const home = join(root, 'home');
  const config = join(home, '.aiwg');
  mkdirSync(project);
  mkdirSync(config, { recursive: true });
  const write = (relative: string, content: string) => {
    const target = resolve(project, relative);
    mkdirSync(resolve(target, '..'), { recursive: true });
    writeFileSync(target, content);
  };
  return {
    root, project, write,
    channel(channel: string) {
      // devMode stays false: channel display never needs an upstream fetch.
      writeFileSync(join(config, 'channel.json'), JSON.stringify({ channel, devMode: false, edgePath: root }));
    },
    async run(extraEnv: NodeJS.ProcessEnv = {}, args: string[] = []) {
      const env = {
        ...process.env, HOME: home, USERPROFILE: home, AIWG_CONFIG: config,
        CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'),
        XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local/share'),
        XDG_CACHE_HOME: join(home, '.cache'), XDG_STATE_HOME: join(home, '.local/state'),
        AIWG_ROOT: repository, AIWG_HOME: repository, AIWG_INSTALLATION_DRIFT: '',
        AIWG_NO_UPDATE_CHECK: '1', NO_UPDATE_NOTIFIER: '1', AIWG_MODEL_CATALOG_URL: '',
        ...extraEnv,
      };
      try {
        const result = await exec(process.execPath, [join(repository, 'tools/cli/doctor.mjs'), '--no-budget-check', ...args], {
          cwd: project, env, timeout: 60_000, maxBuffer: 4 * 1024 * 1024,
        });
        return { ...result, exitCode: 0 };
      } catch (error) {
        const result = error as { code?: number | string; signal?: string; stdout?: string; stderr?: string };
        // A spawn failure or timeout cannot stand in for a diagnostic exit.
        if (typeof result.code !== 'number' || result.signal) throw error;
        return { stdout: result.stdout ?? '', stderr: result.stderr ?? '', exitCode: result.code };
      }
    },
    cleanup() { rmSync(root, { recursive: true, force: true }); },
  };
}
