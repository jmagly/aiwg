// Deploys sdlc-complete and ux-complete together and alone on one provider.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');
const temporary: string[] = [];
const spawnBound = 600_000;
afterAll(() => { for (const dir of temporary.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

function deploy(label: string, frameworks: string[]) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-sdlc-ux-'));
  temporary.push(base);
  const project = path.join(base, 'project');
  const home = path.join(base, 'home');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(path.join(home, '.aiwg'), { recursive: true });
  fs.writeFileSync(path.join(home, '.aiwg/channel.json'), JSON.stringify({
    channel: 'edge', edgePath: root, devMode: true,
  }));
  const logs: string[] = [];
  for (const framework of frameworks) {
    const stdoutPath = path.join(base, `${framework}-stdout.log`);
    const stderrPath = path.join(base, `${framework}-stderr.log`);
    const stdoutFd = fs.openSync(stdoutPath, 'w');
    const stderrFd = fs.openSync(stderrPath, 'w');
    let status = 1;
    try {
      const result = spawnSync(process.execPath, [path.join(root, 'bin/aiwg.mjs'),
        'use', framework, '--provider', 'codex', '--target', project,
        '--copy-all', '--no-project-local', '--no-utils', '--json'], {
        cwd: project, stdio: ['ignore', stdoutFd, stderrFd], timeout: spawnBound,
        env: { ...process.env, HOME: home, USERPROFILE: home, AIWG_ROOT: root,
          XDG_DATA_HOME: path.join(home, 'data'), XDG_CONFIG_HOME: path.join(home, 'config'),
          XDG_CACHE_HOME: path.join(home, 'cache'),
          AIWG_USER_REGISTRY_PATH: path.join(home, 'installed.json'), NO_UPDATE_NOTIFIER: '1' },
      });
      status = result.error ? 1 : result.status ?? 1;
    } finally {
      fs.closeSync(stdoutFd);
      fs.closeSync(stderrFd);
    }
    logs.push(fs.readFileSync(stdoutPath, 'utf8'), fs.readFileSync(stderrPath, 'utf8'));
    expect(status, `${label} ${framework}\n${logs.at(-2)}\n${logs.at(-1)}`).toBe(0);
  }
  return project;
}

function files(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const target = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      try { return fs.statSync(target).isFile() ? [target] : []; }
      catch { return [target]; }
    }
    return entry.isDirectory() ? files(target) : [target];
  });
}

function text(project: string) {
  return files(project).filter(file => /\.(md|toml|json|yaml|yml|txt)$/i.test(file))
    .map(file => ({ file, body: fs.readFileSync(file, 'utf8') }));
}

function installed(project: string): string[] {
  return Object.keys(JSON.parse(fs.readFileSync(path.join(project, '.aiwg/aiwg.config'), 'utf8')).installed);
}

describe('sdlc and ux deployment complement', () => {
  it('keeps ux-complete alone free of sdlc agent files', () => {
    const project = deploy('ux-only', ['ux-complete']);
    expect(installed(project)).toContain('ux');
    expect(installed(project)).not.toContain('sdlc');
    const bodies = text(project);
    expect(bodies.some(item => path.basename(path.dirname(item.file)) === 'flow-ux-studio'
      && item.body.includes('When those keys are absent') && item.body.includes('ux-lead'))).toBe(true);
    expect(bodies.some(item => item.body.includes('completed verify results feed test evidence'))).toBe(true);
    for (const id of ['ux-lead', 'product-designer', 'accessibility-specialist', 'frontend-specialist', 'react-expert']) {
      expect(bodies.some(item => path.basename(item.file).startsWith(id)), id).toBe(false);
    }
    const owned = bodies.filter(item => /(?:^|\/)(flow-ux-studio|ux-studio-orchestrator|ux-[a-z0-9-]+)(?:\/|\.(?:md|toml)$)/.test(item.file.split(path.sep).join('/')));
    expect(owned.length).toBeGreaterThan(0);
    expect(owned.some(item => item.body.includes('agentic/code/frameworks/sdlc-complete'))).toBe(false);
    expect(owned.some(item => /\]\([^)]*sdlc-complete/.test(item.body))).toBe(false);
  }, 700_000);

  it('keeps sdlc-complete alone on its existing UX path', () => {
    const project = deploy('sdlc-only', ['sdlc-complete']);
    expect(installed(project)).toContain('sdlc');
    expect(installed(project)).not.toContain('ux');
    const bodies = text(project);
    expect(bodies.some(item => path.basename(path.dirname(item.file)) === 'flow-ux-studio')).toBe(false);
    const offered = bodies.filter(item => item.body.includes('When those keys are absent') && item.body.includes('flow-ux-studio'));
    expect(offered.length).toBeGreaterThan(0);
    expect(bodies.some(item => item.body.includes('07-handoff.md') && item.body.includes('pending handoff is not a task source'))).toBe(true);
    expect(bodies.some(item => item.body.includes('06-verify.md') && item.body.includes('gap, not a pass'))).toBe(true);
    expect(bodies.some(item => item.body.includes('agentic/code/frameworks/ux-complete'))).toBe(false);
    expect(bodies.some(item => /\]\([^)]*ux-complete/.test(item.body))).toBe(false);
    expect(bodies.some(item => path.basename(item.file).startsWith('ux-lead'))).toBe(true);
  }, 700_000);

  it('connects handoff and verify evidence when both frameworks are installed', () => {
    const project = deploy('both', ['sdlc-complete', 'ux-complete']);
    const keys = installed(project);
    expect(keys).toEqual(expect.arrayContaining(['sdlc', 'ux']));
    const bodies = text(project);
    expect(bodies.some(item => path.basename(path.dirname(item.file)) === 'flow-ux-studio' && item.body.includes('ux-lead'))).toBe(true);
    expect(bodies.some(item => path.basename(item.file).startsWith('ux-lead') && item.body.includes('flow-ux-studio'))).toBe(true);
    expect(bodies.some(item => item.body.includes('07-handoff.md') && item.body.includes('flow-guided-implementation'))).toBe(true);
    expect(bodies.some(item => item.body.includes('06-verify.md') && item.body.includes('test evidence'))).toBe(true);
    expect(bodies.some(item => item.body.includes('aiwg models resolve'))).toBe(true);
    expect(bodies.some(item => item.body.includes('06-verify.md') && item.body.includes('gap, not a pass'))).toBe(true);
  }, 1_300_000);
});
