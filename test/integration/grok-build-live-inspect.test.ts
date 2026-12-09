/**
 * Live `grok inspect` end-to-end check for `aiwg use --provider grok-build`.
 *
 * Runs only when a real Grok Build CLI is resolvable: `AIWG_GROK_BUILD_BIN`
 * (absolute path) or `grok` on PATH. Otherwise every case skips cleanly, so CI
 * without the binary stays deterministic. Credential-free: `grok inspect` is a
 * local discovery report; no login, model call, or network-backed run occurs.
 *
 * Folder trust is granted with `grok --trust inspect` inside a disposable HOME
 * created for this test only; the operator's real `~/.grok` trust store is
 * never read or written.
 *
 * @issue #2577
 */
import { afterEach, describe, expect, it } from 'vitest';
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(__dirname, '../..');
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function resolveGrok(): string | null {
  const candidates = process.env.AIWG_GROK_BUILD_BIN
    ? [process.env.AIWG_GROK_BUILD_BIN]
    : (process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map(dir => path.join(dir, 'grok'));
  for (const candidate of candidates) {
    if (!path.isAbsolute(candidate)) continue;
    try { accessSync(candidate, constants.X_OK); } catch { continue; }
    const version = spawnSync(candidate, ['--version'], { encoding: 'utf8', timeout: 15_000 });
    if (version.status === 0 && /\bgrok\s+\d+\.\d+\.\d+/.test(version.stdout)) return candidate;
  }
  return null;
}

const GROK = resolveGrok();

type InspectReport = {
  grokVersion?: string;
  projectTrusted?: boolean;
  projectInstructions?: Array<{ path?: string; fileType?: string; scope?: string }>;
  skills?: Array<{ name?: string; source?: { type?: string; path?: string } }>;
  agents?: Array<{ name?: string; source?: { type?: string; path?: string } }>;
};

function isolated(prefix: string): string {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(root);
  return root;
}

function inspect(grok: string, args: string[], env: NodeJS.ProcessEnv, cwd: string): InspectReport {
  const result = spawnSync(grok, [...args, 'inspect', '--json'], { cwd, env, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as InspectReport;
}

function runAiwg(args: string[], env: NodeJS.ProcessEnv, cwd: string) {
  const routerUrl = pathToFileURL(path.join(REPO_ROOT, 'src/cli/router.ts')).href;
  const runner = `import { run } from ${JSON.stringify(routerUrl)}; await run(process.argv.slice(1), { cwd: process.env.AIWG_TEST_PROJECT_ROOT }); process.exit(typeof process.exitCode === 'number' ? process.exitCode : 0);`;
  const result = spawnSync(process.execPath, ['--import', pathToFileURL(require.resolve('tsx')).href, '--eval', runner, ...args], {
    cwd, env, encoding: 'utf8', timeout: 360_000,
  });
  let json: Record<string, unknown> = {};
  try { json = result.stdout ? JSON.parse(result.stdout) : {}; } catch { json = { raw: result.stdout }; }
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '', json };
}

const managed = (dir: string): string[] => {
  const manifest = path.join(dir, '.aiwg-manifest.json');
  if (!existsSync(manifest)) return [];
  return Object.keys((JSON.parse(readFileSync(manifest, 'utf8')) as { managed?: Record<string, unknown> }).managed ?? {})
    .filter(name => name.endsWith('.md'));
};

describe.skipIf(!GROK)('live grok inspect after aiwg use --provider grok-build (#2577)', () => {
  it('deploys, passes native inspection, and removes cleanly against the real CLI', ({ skip }) => {
    const grok = GROK!;
    const home = isolated('aiwg-grok-live-home-');
    const project = isolated('aiwg-grok-live-project-');
    const grokHome = path.join(home, '.grok');
    mkdirSync(path.join(home, '.aiwg'), { recursive: true });
    writeFileSync(path.join(home, '.aiwg', 'channel.json'), JSON.stringify({ channel: 'edge', edgePath: REPO_ROOT, devMode: true }));
    writeFileSync(path.join(project, 'README.md'), '# Operator readme\n');
    const env: NodeJS.ProcessEnv = {
      HOME: home,
      USERPROFILE: home,
      GROK_HOME: grokHome,
      XDG_CACHE_HOME: path.join(home, '.cache'),
      XDG_CONFIG_HOME: path.join(home, '.config'),
      XDG_DATA_HOME: path.join(home, '.local', 'share'),
      AIWG_USER_REGISTRY_PATH: path.join(home, '.aiwg', 'installed.json'),
      AIWG_TEST_PROJECT_ROOT: project,
      NO_UPDATE_NOTIFIER: '1',
      PATH: [path.dirname(grok), path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
    };

    // Record folder trust in the disposable HOME only. Releases without a
    // global --trust flag cannot be trusted headlessly; skip rather than guess.
    const trustRun = spawnSync(grok, ['--trust', 'inspect', '--json'], { cwd: project, env, encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
    let trusted = false;
    try { trusted = trustRun.status === 0 && (JSON.parse(trustRun.stdout) as InspectReport).projectTrusted === true; } catch { trusted = false; }
    if (!trusted) skip(`grok at ${grok} could not record headless folder trust in a disposable HOME`);
    expect(readFileSync(path.join(grokHome, 'trusted_folders.toml'), 'utf8')).toContain(project);

    // --copy compiles native agents so inspect also covers .grok/agents.
    const use = runAiwg(['use', 'all', '--provider', 'grok-build', '--scope', 'project', '--copy', '--json'], env, project);
    expect(use.status, use.stderr || use.stdout).toBe(0);
    const provider = (use.json.providers as Array<{ provider: string; verificationLevel?: string; findings: Array<{ id: string; severity: string }> }>)
      .find(entry => entry.provider === 'grok-build');
    expect(provider?.findings.map(finding => finding.id)).toContain('grok-inspect-ok');
    expect(provider?.findings.map(finding => finding.id)).not.toContain('grok-inspect-failed');
    expect(provider?.verificationLevel).toBe('native-inspection');

    // Independently re-read the real report: AGENTS.md, every AIWG rule and
    // every AIWG project skill must be discovered by Grok Build itself.
    const report = inspect(grok, [], env, project);
    expect(report.projectTrusted).toBe(true);
    const instructions = (report.projectInstructions ?? []).map(entry => path.relative(project, entry.path ?? ''));
    expect(instructions).toContain('AGENTS.md');
    const rules = managed(path.join(project, '.grok', 'rules'));
    expect(rules.length).toBeGreaterThan(1);
    for (const rule of rules) expect(instructions, rule).toContain(path.join('.grok', 'rules', rule));
    const agents = managed(path.join(project, '.grok', 'agents'));
    expect(agents.length).toBeGreaterThan(0);
    const projectAgents = new Set((report.agents ?? []).filter(agent => agent.source?.type === 'project')
      .map(agent => path.basename(agent.source?.path ?? '')));
    for (const agent of agents) expect(projectAgents.has(agent), agent).toBe(true);
    const projectSkills = new Set((report.skills ?? []).filter(skill => skill.source?.type === 'project').map(skill => skill.name));
    const skillsDir = path.join(project, '.grok', 'skills');
    const deployedSkills = existsSync(skillsDir)
      ? readdirSync(skillsDir).filter(name => existsSync(path.join(skillsDir, name, 'SKILL.md')))
      : [];
    expect(deployedSkills.length).toBeGreaterThan(0);
    for (const skill of deployedSkills) expect(projectSkills.has(skill), skill).toBe(true);

    const removal = runAiwg(['remove', 'grok-build', '--provider', 'grok-build'], env, project);
    expect(removal.status, removal.stderr || removal.stdout).toBe(0);
    const afterRemoval = inspect(grok, [], env, project);
    expect((afterRemoval.projectInstructions ?? []).filter(entry => entry.fileType === 'rules')).toEqual([]);
    expect((afterRemoval.skills ?? []).filter(skill => skill.source?.type === 'project')).toEqual([]);
    expect((afterRemoval.agents ?? []).filter(agent => agent.source?.type === 'project')).toEqual([]);
    expect(readFileSync(path.join(project, 'README.md'), 'utf8')).toBe('# Operator readme\n');
  }, 420_000);
});

describe.skipIf(Boolean(GROK))('live grok inspect (binary absent)', () => {
  it('skips cleanly when no Grok Build CLI is resolvable', () => {
    expect(GROK).toBeNull();
  });
});
