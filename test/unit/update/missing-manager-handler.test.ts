// A package-manager refusal is terminal even when the update handler is called directly.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

vi.mock('../../../src/update/service.mjs', () => ({ updateInstallation: vi.fn() }));
import { updateInstallation } from '../../../src/update/service.mjs';
import * as installationManager from '../../../src/installation/manager.mjs';
import { refreshHandler } from '../../../src/cli/handlers/refresh.js';
import { updateHandler } from '../../../src/cli/handlers/update.js';

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });

describe('update handler missing-manager refusal', () => {
  it.each([{ args: [] }, { args: ['--dry-run'] }])('returns the launcher exit code and diagnostic with args $args', async ({ args }) => {
    const root = mkdtempSync(path.join(tmpdir(), 'aiwg-handler-no-manager-'));
    roots.push(root);
    const error = Object.assign(new Error('no npm package manager executable is recorded\naiwg installation switch --root <root> --method npm --manager <absolute-path-to-npm>'),
      { code: 'AIWG_INSTALLATION_MANAGER_MISSING' });
    vi.mocked(updateInstallation).mockRejectedValue(error);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = await updateHandler.execute({ args, rawArgs: ['update', ...args], cwd: root, frameworkRoot: root });
    expect(result).toEqual({ exitCode: 1, message: error.message });
    expect(log.mock.calls.flat().join('\n')).not.toContain('Continuing with re-deployment');
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('direct refresh handler missing-manager refusal', () => {
  it.each([{ args: [] }, { args: ['--dry-run'] }])('refuses before provider detection with args $args', async ({ args }) => {
    const root = mkdtempSync(path.join(tmpdir(), 'aiwg-refresh-no-manager-'));
    roots.push(root);
    vi.spyOn(installationManager, 'inspectInstallation').mockReturnValue({
      state: 'aligned', actualMethod: 'npm', actualRoot: root, frameworkRoot: root, launcher: null, drift: [],
      identity: { ...installationManager.createInstallationIdentity({ actualRoot: root, method: 'npm' }), managerExecutable: null },
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const result = await refreshHandler.execute({ args, rawArgs: ['refresh', ...args], cwd: root, frameworkRoot: root });
    expect(result.exitCode).toBe(1);
    expect(result.message).toContain('no npm package manager executable is recorded');
    expect(result.message).toContain('--method npm --manager <absolute-path-to-npm>');
    expect(log).not.toHaveBeenCalled();
  });
});
