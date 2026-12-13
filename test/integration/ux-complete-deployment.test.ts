// Exercises UX framework deployment through the existing CLI on every provider.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');
const providers = ['antigravity', 'claude', 'factory', 'codex', 'opencode', 'copilot',
  'cursor', 'flue', 'pi', 'omp', 'deepseek-harness', 'warp', 'devin', 'hermes',
  'openclaw', 'openhuman', 'grokbot', 'grok-build', 'muse', 'generic'];
let temporary: string;
beforeAll(() => { temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-ux-deploy-')); });
afterAll(() => { fs.rmSync(temporary, { recursive: true, force: true }); });

function deploy(provider: string, framework = 'ux-complete', flags: string[] = []) {
  const base = path.join(temporary, `${provider}-${framework}-${flags.length}`);
  const project = path.join(base, 'project');
  const home = path.join(base, 'home');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(path.join(home, '.aiwg'), { recursive: true });
  fs.writeFileSync(path.join(home, '.aiwg/channel.json'), JSON.stringify({
    channel: 'edge', edgePath: root, devMode: true,
  }));
  // File descriptors preserve real CLI output where sandboxed sync pipes fail.
  const stdoutPath = path.join(base, 'stdout.log');
  const stderrPath = path.join(base, 'stderr.log');
  const stdoutFd = fs.openSync(stdoutPath, 'w');
  const stderrFd = fs.openSync(stderrPath, 'w');
  let result: ReturnType<typeof spawnSync>;
  try {
    result = spawnSync(process.execPath, [path.join(root, 'bin/aiwg.mjs'),
      'use', framework, '--provider', provider, '--target', project,
      '--no-project-local', '--no-utils', '--json', ...flags,
      ...(provider === 'grokbot' ? ['--scope', 'user'] : []),
    ], {
      cwd: project, stdio: ['ignore', stdoutFd, stderrFd], timeout: 120_000,
      env: { ...process.env, HOME: home, USERPROFILE: home, AIWG_ROOT: root,
        XDG_DATA_HOME: path.join(home, 'data'), XDG_CONFIG_HOME: path.join(home, 'config'),
        XDG_CACHE_HOME: path.join(home, 'cache'), HERMES_HOME: path.join(home, '.hermes'),
        GROK_HOME: path.join(home, '.grok'), AIWG_GROKBOT_SKILLS_DIR: path.join(home, 'grokbot-skills'),
        AIWG_USER_REGISTRY_PATH: path.join(home, 'installed.json'), NO_UPDATE_NOTIFIER: '1',
      },
    });
  } finally {
    fs.closeSync(stdoutFd);
    fs.closeSync(stderrFd);
  }
  return { ...result, status: result.error ? 1 : result.status,
    stdout: fs.readFileSync(stdoutPath, 'utf8'), stderr: fs.readFileSync(stderrPath, 'utf8'),
    base, project };
}

function findNamed(rootDir: string, name: string): string[] {
  if (!fs.existsSync(rootDir)) return [];
  return fs.readdirSync(rootDir, { withFileTypes: true }).flatMap(entry => {
    if (entry.isSymbolicLink()) return [];
    const target = path.join(rootDir, entry.name);
    if (entry.isDirectory()) return findNamed(target, name);
    return entry.name === name ? [target] : [];
  });
}

describe('UX Complete provider matrix', () => {
  it('tracks the full deployment provider matrix', () => {
    const script = fs.readFileSync(path.join(root, 'tools/agents/deploy-agents-core.mjs'), 'utf8');
    const declared = script.match(/const AVAILABLE_PROVIDERS = (\[[^;]+\]);/)![1];
    expect(providers).toEqual(JSON.parse(declared.replaceAll("'", '"')));
  });

  it.each(providers)('deploys ux-complete on %s with a discoverable kernel quickref', provider => {
    const result = deploy(provider);
    expect(result.status, `${result.stdout}\n${result.stderr}\n${result.error ?? ''}`).toBe(0);
    const json = JSON.parse(result.stdout);
    expect(json.schema).toBe('aiwg.use.result.v1');
    const quickrefs = findNamed(result.base, 'SKILL.md').filter(file =>
      path.basename(path.dirname(file)) === 'ux-quickref');
    expect(quickrefs.length, provider).toBeGreaterThan(0);
    expect(fs.readFileSync(quickrefs[0], 'utf8')).toContain('UX Complete Quick Reference');
    const config = JSON.parse(fs.readFileSync(path.join(result.project, '.aiwg/aiwg.config'), 'utf8'));
    expect(Object.keys(config.installed)).toContain('ux');
  }, 150_000);

  it('deploys the ux alias and copies the standard flow with its reference on request', () => {
    const result = deploy('codex', 'ux', ['--copy-all']);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const flow = path.join(result.project, '.agents/skills/flow-ux-studio/SKILL.md');
    expect(fs.readFileSync(flow, 'utf8')).toContain('Hold Gate B **after stage 6**');
    expect(fs.readFileSync(path.join(path.dirname(flow), 'references/tool-map.md'), 'utf8'))
      .toContain('ux.a11y-design');
    expect(findNamed(result.project, 'ux-studio-orchestrator.toml').length).toBe(1);
  }, 150_000);

  it('dry-run leaves UX content undeployed', () => {
    const result = deploy('codex', 'ux-complete', ['--dry-run']);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(findNamed(result.project, 'SKILL.md')).toEqual([]);
  }, 150_000);
});
