import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadPrebuiltDeploymentIndex } from '../../src/artifacts/prebuilt-deployment.js';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawnSync: vi.fn(actual.spawnSync) };
});

const REPO_ROOT = path.resolve(__dirname, '../..');
const BIN = path.join(REPO_ROOT, 'bin', 'aiwg.mjs');
const roots: string[] = [];

function isolatedRoot(prefix: string): string {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(root);
  return root;
}

function runUse(
  projectRoot: string,
  homeRoot: string,
  providerArgs: string[],
  options: { copyAll?: boolean } = {},
) {
  const result = spawnSync(process.execPath, [
    BIN,
    'use', 'sdlc',
    ...providerArgs,
    '--target', projectRoot,
    '--no-utils',
    '--no-project-local',
    ...(options.copyAll === false ? [] : ['--copy-all']),
    '--json',
  ], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 180_000,
    env: {
      ...process.env,
      HOME: homeRoot,
      USERPROFILE: homeRoot,
      XDG_CACHE_HOME: path.join(homeRoot, '.cache'),
      XDG_CONFIG_HOME: path.join(homeRoot, '.config'),
      XDG_DATA_HOME: path.join(homeRoot, '.local', 'share'),
      AIWG_CONFIG: path.join(homeRoot, '.aiwg'),
      NO_UPDATE_NOTIFIER: '1',
    },
  });
  return {
    exitCode: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: [result.stderr, result.error?.message, result.signal ? `Child terminated by ${result.signal}` : ''].filter(Boolean).join('\n'),
    payload: JSON.parse(result.stdout || '{}'),
  };
}

function runUseHuman(projectRoot: string, homeRoot: string, providerArgs: string[], width = 80) {
  const result = spawnSync(process.execPath, [
    BIN,
    'use', 'sdlc',
    ...providerArgs,
    '--target', projectRoot,
    '--no-utils',
    '--no-project-local',
    '--copy-all',
  ], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 180_000,
    env: {
      ...process.env,
      HOME: homeRoot,
      USERPROFILE: homeRoot,
      XDG_CACHE_HOME: path.join(homeRoot, '.cache'),
      XDG_CONFIG_HOME: path.join(homeRoot, '.config'),
      XDG_DATA_HOME: path.join(homeRoot, '.local', 'share'),
      AIWG_CONFIG: path.join(homeRoot, '.aiwg'),
      NO_UPDATE_NOTIFIER: '1',
      NO_COLOR: '1',
      COLUMNS: String(width),
    },
  });
  return {
    exitCode: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: [result.stderr, result.error?.message, result.signal ? `Child terminated by ${result.signal}` : ''].filter(Boolean).join('\n'),
  };
}

function runFrameworkIndexStats(homeRoot: string) {
  const result = spawnSync(process.execPath, [BIN, 'index', 'stats', '--graph', 'framework', '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      HOME: homeRoot,
      USERPROFILE: homeRoot,
      XDG_CACHE_HOME: path.join(homeRoot, '.cache'),
      XDG_CONFIG_HOME: path.join(homeRoot, '.config'),
      XDG_DATA_HOME: path.join(homeRoot, '.local', 'share'),
      AIWG_CONFIG: path.join(homeRoot, '.aiwg'),
      NO_UPDATE_NOTIFIER: '1',
    },
  });
  expect(result.status, result.stderr || result.stdout).toBe(0);
  return JSON.parse(result.stdout || '{}');
}

function runDiscover(projectRoot: string, homeRoot: string) {
  const result = spawnSync(process.execPath, [
    BIN, 'discover', 'requirements review', '--json', '--compact',
  ], {
    cwd: projectRoot,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      HOME: homeRoot,
      USERPROFILE: homeRoot,
      XDG_CACHE_HOME: path.join(homeRoot, '.cache'),
      XDG_CONFIG_HOME: path.join(homeRoot, '.config'),
      XDG_DATA_HOME: path.join(homeRoot, '.local', 'share'),
      AIWG_CONFIG: path.join(homeRoot, '.aiwg'),
      NO_UPDATE_NOTIFIER: '1',
    },
  });
  expect(result.status, result.stderr || result.stdout).toBe(0);
  return JSON.parse(result.stdout || '{}');
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('human-output child failure diagnostics', () => {
  it('retains timeout and signal when the child has no exit status', () => {
    const error = Object.assign(new Error('spawnSync node ETIMEDOUT'), { code: 'ETIMEDOUT' });
    vi.mocked(spawnSync).mockReturnValueOnce({
      pid: 1, output: [null, 'Building capability index…', ''],
      stdout: 'Building capability index…', stderr: '', status: null,
      signal: 'SIGTERM', error,
    });
    const result = runUseHuman(os.tmpdir(), os.tmpdir(), ['--provider', 'codex']);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('Building capability index');
    expect(result.stderr).toContain('ETIMEDOUT');
    expect(result.stderr).toContain('SIGTERM');
  });
});

describe.sequential('aiwg use self-verifying provider deployment (#2069)', () => {
  it('migrates legacy generated context through deployment and retains operator notes on redeploy (#3762)', () => {
    const projectRoot = isolatedRoot('aiwg-use-context-project-');
    const homeRoot = isolatedRoot('aiwg-use-context-home-');
    mkdirSync(path.join(projectRoot, '.aiwg'));
    const notes = '# Local notes\n\nUse the team fixture convention.\n';
    writeFileSync(path.join(projectRoot, '.aiwg/AIWG.md'),
      '# AIWG.md\n<!-- aiwg-managed -->\n<!-- Normalized project-local AIWG context. Operator notes may live outside AIWG-managed blocks. -->\n'
      + '<!-- aiwg-context-finalization:START -->\nLegacy generated context.\n<!-- aiwg-context-finalization:END -->\n' + notes);
    for (let pass = 0; pass < 2; pass++) {
      const result = runUse(projectRoot, homeRoot, ['--provider', 'codex']);
      expect(result.exitCode, result.stderr || result.stdout).toBe(0);
      expect(readFileSync(path.join(projectRoot, '.aiwg/AIWG.md'), 'utf8')).toBe(notes);
      const rootContext = readFileSync(path.join(projectRoot, 'AIWG.md'), 'utf8');
      expect(rootContext).toContain(notes.trim());
      expect(rootContext).not.toContain('Legacy generated context.');
      expect(result.payload.findings.some((item: { id: string }) => item.id === 'context-diagnostic:duplicate-generated-context')).toBe(false);
    }
  }, 240_000);

  it('returns a planned preview without mutating the target', () => {
    const projectRoot = isolatedRoot('aiwg-use-verify-preview-project-');
    const homeRoot = isolatedRoot('aiwg-use-verify-preview-home-');
    // Exercise the production default profile here. Full-copy behavior is
    // covered by the deployment cases below; coupling this preview assertion
    // to --copy-all made it compete with unrelated package/index builders in
    // the release suite even though a preview must remain lightweight.
    const result = runUse(
      projectRoot,
      homeRoot,
      ['--provider', 'codex', '--dry-run'],
      { copyAll: false },
    );

    expect(result.exitCode, result.stderr || result.stdout).toBe(0);
    expect(result.payload).toMatchObject({ outcome: 'planned', dryRun: true, exitClassification: 'preview' });
    expect(result.payload.providers[0].outcome).toBe('planned');
    expect(readdirSync(projectRoot)).toEqual([]);
  });

  it('verifies fresh and repeated Codex deployment with pure machine output', () => {
    const projectRoot = isolatedRoot('aiwg-use-verify-codex-project-');
    const homeRoot = isolatedRoot('aiwg-use-verify-codex-home-');
    const first = runUse(projectRoot, homeRoot, ['--provider', 'codex']);
    expect(existsSync(path.join(projectRoot, '.aiwg/AIWG.md'))).toBe(false);
    const firstDiscovery = runDiscover(projectRoot, homeRoot);
    const repeated = runUse(projectRoot, homeRoot, ['--provider', 'codex']);
    expect(existsSync(path.join(projectRoot, '.aiwg/AIWG.md'))).toBe(false);
    const repeatedDiscovery = runDiscover(projectRoot, homeRoot);

    for (const result of [first, repeated]) {
      expect(result.exitCode, result.stderr || result.stdout).toBe(0);
      expect(result.stderr).toBe('');
      expect(result.payload).toMatchObject({
        schema: 'aiwg.use.result.v1',
        // Codex refreshes deployed skills between turns, so a successful
        // deployment is simply ready — no restart is a precondition (#2309).
        outcome: 'ready',
        exitClassification: 'success',
        exitCode: 0,
      });
      expect(result.payload.findings).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: 'provider-drift:policy-exempt:0',
          severity: 'info',
        }),
      ]));
      expect(result.payload.discovery.byType).toEqual(expect.objectContaining({
        agent: expect.any(Number),
        skill: expect.any(Number),
        command: expect.any(Number),
        rule: expect.any(Number),
        behavior: expect.any(Number),
        template: expect.any(Number),
        flow: expect.any(Number),
        runbook: expect.any(Number),
        schema: expect.any(Number),
      }));
      expect(result.payload.findings.filter((item: { severity: string }) => item.severity === 'blocking')).toHaveLength(0);
    }
    const stats = runFrameworkIndexStats(homeRoot);
    for (const result of [first, repeated]) {
      expect(result.payload.discovery).toMatchObject({
        graph: 'framework',
        totalArtifacts: stats.totalArtifacts,
      });
      expect(result.payload.discovery.byType).toMatchObject(stats.byType);
    }
    expect(existsSync(path.join(projectRoot, '.agents', 'skills'))).toBe(true);
    expect(existsSync(path.join(projectRoot, 'AGENTS.md'))).toBe(true);
    for (const discovery of [firstDiscovery, repeatedDiscovery]) {
      expect(discovery.total).toBeGreaterThan(0);
      expect(discovery.results[0].provenance.graph).toBe('framework');
    }
    // The framework index is keyed by AIWG root (#3308); this run used exactly one root.
    const rootsDir = path.join(homeRoot, '.local', 'share', 'aiwg', 'index', 'roots');
    const rootKeys = readdirSync(rootsDir);
    expect(rootKeys).toHaveLength(1);
    const indexRoot = path.join(rootsDir, rootKeys[0]);
    const fortemiRoot = path.join(indexRoot, 'fortemi-core', 'framework');
    if (loadPrebuiltDeploymentIndex(REPO_ROOT)) {
      expect(existsSync(path.join(indexRoot, 'framework', 'metadata.json'))).toBe(false);
      expect(existsSync(path.join(fortemiRoot, 'aiwg-fortemi-index-v2.json'))).toBe(false);
    } else {
      const fortemiManifest = JSON.parse(readFileSync(path.join(fortemiRoot, 'manifest.json'), 'utf8'));
      const frameworkMetadata = JSON.parse(readFileSync(path.join(indexRoot, 'framework', 'metadata.json'), 'utf8'));
      expect(existsSync(path.join(fortemiRoot, 'aiwg-fortemi-index-v2.json'))).toBe(true);
      expect(fortemiManifest.item_count).toBe(stats.totalArtifacts);
      expect(fortemiManifest.source_index_built_at).toBe(frameworkMetadata.builtAt);
    }
  }, 120_000);

  it('keeps default non-TTY output compact, colorless, and free of registry chatter', () => {
    const projectRoot = isolatedRoot('aiwg-use-output-codex-project-');
    const homeRoot = isolatedRoot('aiwg-use-output-codex-home-');
    const result = runUseHuman(projectRoot, homeRoot, ['--provider', 'codex'], 80);

    expect(result.exitCode, result.stderr || result.stdout).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('AIWG ready');
    expect(result.stdout).not.toContain('provider reload required');
    expect(result.stdout).toContain('Deployed to OpenAI Codex (codex)');
    expect(result.stdout).toContain('Indexed for discovery');
    // The conditional fallback still appears; the imperative restart does not (#2309).
    expect(result.stdout).toContain('If something is missing');
    expect(result.stdout).not.toContain('Restart or reopen Codex');
    expect(result.stdout).not.toContain('Registered ');
    expect(result.stdout).not.toContain('reload rationale');
    expect(result.stdout).not.toMatch(/\x1b\[/);
    expect(result.stdout.split('\n').every((line) => line.length <= 80)).toBe(true);
    // The child allows 180s; this output assertion is not a performance gate.
  }, 210_000);

  it('verifies a native-skills provider deployment', () => {
    const projectRoot = isolatedRoot('aiwg-use-verify-cursor-project-');
    const homeRoot = isolatedRoot('aiwg-use-verify-cursor-home-');
    const result = runUse(projectRoot, homeRoot, ['--provider', 'cursor']);

    expect(result.exitCode, result.stderr || result.stdout).toBe(0);
    expect(result.payload.providers).toEqual([
      expect.objectContaining({ provider: 'cursor', outcome: 'ready-restart-required' }),
    ]);
    expect(existsSync(path.join(projectRoot, '.cursor', 'skills'))).toBe(true);
  }, 30_000);

  it('reports the home-scope OpenClaw context limitation as an advisory, not a failure', () => {
    const projectRoot = isolatedRoot('aiwg-use-verify-openclaw-project-');
    const homeRoot = isolatedRoot('aiwg-use-verify-openclaw-home-');
    const repoSkillsRoot = path.join(REPO_ROOT, '.agents', 'skills');
    const repoSkillsBefore = existsSync(repoSkillsRoot) ? readdirSync(repoSkillsRoot).sort() : [];
    const result = runUse(projectRoot, homeRoot, ['--provider', 'openclaw']);

    expect(result.exitCode, result.stderr || result.stdout).toBe(0);
    expect(result.payload.outcome).toBe('ready-restart-required');
    expect(result.payload.providers[0]).toMatchObject({ provider: 'openclaw', scope: 'user' });
    expect(result.payload.findings).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'context-provider-unsupported', severity: 'advisory' }),
    ]));
    expect(result.payload.findings.some((item: { severity: string }) => item.severity === 'blocking')).toBe(false);
    expect(existsSync(path.join(homeRoot, '.openclaw', 'skills'))).toBe(true);
    expect(readdirSync(path.join(projectRoot, '.agents', 'skills')).length).toBeGreaterThan(0);
    expect(existsSync(repoSkillsRoot) ? readdirSync(repoSkillsRoot).sort() : []).toEqual(repoSkillsBefore);
  }, 60_000);

  it('verifies every provider and computes one deterministic multi-provider outcome', () => {
    const projectRoot = isolatedRoot('aiwg-use-verify-multi-project-');
    const homeRoot = isolatedRoot('aiwg-use-verify-multi-home-');
    const result = runUse(projectRoot, homeRoot, ['--providers', 'codex,claude']);

    expect(result.exitCode, result.stderr || result.stdout).toBe(0);
    // Claude Code still requires a restart, so the aggregate does too — the
    // multi-provider outcome is the strictest of its members (#2309).
    expect(result.payload.outcome).toBe('ready-restart-required');
    expect(result.payload.providers.map((provider: { provider: string }) => provider.provider)).toEqual(['codex', 'claude']);
    expect(result.payload.providers.map(
      (provider: { provider: string; outcome: string; reloadPolicy: string }) =>
        [provider.provider, provider.outcome, provider.reloadPolicy],
    )).toEqual([
      ['codex', 'ready', 'live-refresh'],
      ['claude', 'ready-restart-required', 'restart-required'],
    ]);
  }, 90_000);
});
