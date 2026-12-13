/** An update must finish in the release it installed, never with the old process's modules. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { withAuthorizedDeployment } from '../../../src/cli/deployment-authorization-context.js';
import { continueInUpdatedRelease, installationFingerprint } from '../../../src/cli/updated-release.js';
import { continuationArgs, continuationForCli } from '../../../src/cli/update-continuation.js';
import { refreshHandler } from '../../../src/cli/handlers/refresh.js';
import { updateHandler } from '../../../src/cli/handlers/update.js';

let root: string;
const install = (version: string) => {
  mkdirSync(path.join(root, 'dist/src/cli'), { recursive: true });
  // Replace the files, as a package manager does.
  for (const file of ['package.json', 'dist/src/cli/router.js']) rmSync(path.join(root, file), { force: true });
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'aiwg', version }));
  writeFileSync(path.join(root, 'dist/src/cli/router.js'), `// ${version}`);
};
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'aiwg-updated-release-')); install('1.0.0'); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('installationFingerprint', () => {
  it('is stable until the installation is replaced', () => {
    const before = installationFingerprint(root);
    expect(installationFingerprint(root)).toBe(before);
    install('1.0.1');
    expect(installationFingerprint(root)).not.toBe(before);
  });

  it('treats an unreadable root as unchanged rather than updated', () => {
    const missing = path.join(root, 'missing');
    expect(installationFingerprint(missing)).toBe(installationFingerprint(missing));
  });
});

describe('continuationArgs', () => {
  it('keeps deployment choices and drops only the version selectors', () => {
    expect(continuationArgs('refresh', ['--channel', 'next', '--provider', 'codex', '--version', '1.2.3',
      '--manager', '/usr/bin/npm', '--offline', '--quiet', '--frameworks', 'sdlc']))
      .toEqual(['refresh', '--skip-update', '--provider', 'codex', '--quiet', '--frameworks', 'sdlc']);
    expect(continuationArgs('update', ['--all'])).toEqual(['update', '--skip-check', '--all']);
    expect(continuationArgs('refresh', ['--skip-update'])).toEqual(['refresh', '--skip-update']);
  });

  it('recognizes an update on a whole command line and nothing else', () => {
    expect(continuationForCli(['-v', 'refresh', '--channel', 'next', '--provider', 'codex']))
      .toEqual(['refresh', '--skip-update', '-v', '--provider', 'codex']);
    for (const [handler, name] of [[refreshHandler, 'refresh'], [updateHandler, 'update']] as const) {
      for (const spelling of [handler.id, ...handler.aliases]) expect(continuationForCli([spelling])?.[0], spelling).toBe(name);
    }
    expect(continuationForCli(['use', 'refresh'])).toBeNull();
    expect(continuationForCli([])).toBeNull();
  });
});

describe('continueInUpdatedRelease', () => {
  it('starts the new CLI and passes its failure on with a retry command', async () => {
    const run = vi.fn().mockResolvedValueOnce({ exitCode: 0 }).mockResolvedValueOnce({ exitCode: 3 });
    await expect(continueInUpdatedRelease({ run }, 'refresh', [])).resolves.toEqual({ exitCode: 0 });
    expect(run).toHaveBeenCalledWith('bin/aiwg.mjs', ['refresh', '--skip-update']);
    const failed = await continueInUpdatedRelease({ run }, 'refresh', ['--provider', 'claude']);
    expect(failed.exitCode).toBe(3);
    expect(failed.message).toContain('aiwg refresh --skip-update --provider claude');
  });

  it('does not carry an approval for the previous release into the new one', async () => {
    const run = vi.fn();
    const result = await withAuthorizedDeployment(() => continueInUpdatedRelease({ run }, 'update', []));
    expect(run).not.toHaveBeenCalled();
    expect(result.exitCode).toBe(1);
    expect(result.message).toContain('aiwg update --skip-check');
  });
});
