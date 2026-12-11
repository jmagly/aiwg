import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadRegistry } from '../../../src/extensions/loader.js';

const OPERATIONAL_DOCS = [
  'docs/providers/capability-matrix.md',
  'docs/getting-started/daemon-and-automation.md',
  'docs/addons/daemon/quickstart.md',
  'docs/guides/external-trigger-jobs.md',
  'docs/guides/tiered-authorization.md',
];

const SCHEDULER_CLAIM_DOCS = [
  ...OPERATIONAL_DOCS,
  'docs/cli/reference.md',
];

function advertisedTopLevelCommands(markdown: string): Set<string> {
  const commands = new Set<string>();
  let inFence = false;

  for (const line of markdown.split(/\r?\n/u)) {
    if (/^\s*```/u.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) continue;

    const match = line.match(/^\s*(?:\$\s*)?aiwg\s+([a-z][a-z0-9-]*)\b/u);
    if (match) commands.add(match[1]);
  }
  return commands;
}

describe('documented AIWG command conformance', () => {
  it('resolves the tiered authorization guide and threat-model evidence links locally', () => {
    for (const page of [
      'docs/guides/tiered-authorization.md',
      'docs/security/tiered-authorization-threat-model.md',
    ]) {
      const filename = resolve(process.cwd(), page);
      const markdown = readFileSync(filename, 'utf8');
      for (const match of markdown.matchAll(/\]\(([^)]+)\)/gu)) {
        const target = match[1].split('#')[0];
        if (!target || /^[a-z]+:/iu.test(target)) continue;
        expect(existsSync(resolve(dirname(filename), target)), `${page}: ${target}`).toBe(true);
      }
    }
  });

  it('only advertises registered top-level commands in operational examples', async () => {
    const { registry, handlerMap } = await loadRegistry();

    for (const relativePath of OPERATIONAL_DOCS) {
      const markdown = readFileSync(resolve(process.cwd(), relativePath), 'utf8');
      for (const command of advertisedTopLevelCommands(markdown)) {
        const resolved = registry.resolveCommand(command);
        expect(resolved, `${relativePath} advertises unregistered command: aiwg ${command}`).toBeTruthy();
        expect(handlerMap.has(resolved!), `${relativePath} has no handler for: aiwg ${command}`).toBe(true);
      }
    }
  });

  it('advertises role assignment flags and roles in real routed CLI help', () => {
    const home = mkdtempSync(join(tmpdir(), 'aiwg-help-conformance-'));
    const cli = resolve('bin/aiwg.mjs');
    const help = (args: string[]) => execFileSync(process.execPath, [cli, ...args], {
      cwd: home, env: { ...process.env, HOME: home, XDG_CONFIG_HOME: home, NO_COLOR: '1' },
      encoding: 'utf8', timeout: 30_000,
    });
    try {
      const models = help(['models', 'resolve', '--help']);
      for (const flag of ['--role-bundle', '--agent', '--repo', '--environment']) expect(models).toContain(flag);
      expect(help(['help'])).toMatch(/roles <command>/);
      for (const namespace of ['config', 'steward']) {
        const usage = help([namespace, 'authorization', 'break-glass', '--help']);
        for (const flag of ['--scope-file', '--reason', '--expires-at', '--max-uses', '--outcome']) expect(usage).toContain(flag);
        expect(usage).not.toContain('use break-glass --help for flags');
      }
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it('does not present the unavailable daemon or schedule commands as runnable examples', () => {
    for (const relativePath of SCHEDULER_CLAIM_DOCS) {
      const markdown = readFileSync(resolve(process.cwd(), relativePath), 'utf8');
      const advertised = advertisedTopLevelCommands(markdown);
      expect(advertised.has('daemon'), relativePath).toBe(false);
      expect(advertised.has('schedule'), relativePath).toBe(false);
    }
  });
});
