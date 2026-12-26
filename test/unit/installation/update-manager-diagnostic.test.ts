// Recovery commands must preserve literal paths in the shell named by the diagnostic.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { assertInstallationUpdateManager, createInstallationIdentity, inspectInstallation, saveInstallationIdentity, switchInstallation } from '../../../src/installation/manager.mjs';
import type { InstallationStatus } from '../../../src/installation/manager.mjs';

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });
function diagnostic(root: string): string {
  const status = { actualMethod: 'npm', actualRoot: root, identity: { method: 'npm', root, managerExecutable: null } } as InstallationStatus;
  try { assertInstallationUpdateManager(status); } catch (error) { return (error as Error).message; }
  throw new Error('Expected missing-manager refusal');
}

describe('missing manager recovery diagnostic', () => {
  it.each(['$(Write-Output injected)', '`whoami`', '%VAR%', 'a path with spaces', "owner's path"])(
    'quotes %s as a literal PowerShell argument', root => {
      const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
      try {
        Object.defineProperty(process, 'platform', { value: 'win32' });
        const message = diagnostic(root);
        expect(message).toContain('PowerShell');
        const quoted = message.match(/switch --root (.*) --method npm/)![1];
        expect(quoted).toBe(`'${root.replaceAll("'", "''")}'`);
        expect(quoted.slice(1, -1).replaceAll("''", "'")).toBe(root);
      } finally { Object.defineProperty(process, 'platform', descriptor); }
    });

  it('keeps POSIX apostrophe escaping', () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      expect(diagnostic("/a path/owner's $(literal)`%VAR%"))
        .toContain("--root '/a path/owner'\\''s $(literal)`%VAR%' --method npm");
    } finally { Object.defineProperty(process, 'platform', descriptor); }
  });

  it('documents the channel and notification defaults restored by switch', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'aiwg-switch-settings-'));
    roots.push(root);
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'aiwg' }));
    const identity = createInstallationIdentity({ actualRoot: root, channel: 'nightly', checkOnStartup: false,
      lastUpdateCheck: 123, updateCheckInterval: 42, env: { PATH: '' } });
    saveInstallationIdentity(identity, { configDir: path.join(root, 'config') });
    const status = switchInstallation({ root, method: 'npm', configDir: path.join(root, 'config'), env: { PATH: '' } });
    expect(identity).toMatchObject({ channel: 'nightly', checkOnStartup: false, lastUpdateCheck: 123, updateCheckInterval: 42 });
    expect(status.identity).toMatchObject({ channel: 'stable', checkOnStartup: true, lastUpdateCheck: null, updateCheckInterval: 86_400_000 });
    expect(diagnostic(root)).toContain('resets the channel to stable, enables startup update notifications, clears the last check, and restores the 24-hour check interval');
    expect(diagnostic(root)).toContain('--channel <current-channel>');
  });

  it('models the unrecorded status without a managerProbe', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'aiwg-unrecorded-status-'));
    roots.push(root);
    const status: InstallationStatus = inspectInstallation({ actualRoot: root, configDir: root, createIfMissing: false });
    expect(status.state).toBe('unrecorded');
    expect(status).not.toHaveProperty('managerProbe');
    const typed: InstallationStatus = { state: 'unrecorded', identity: null, actualRoot: root,
      actualMethod: 'npm', frameworkRoot: root, launcher: null, drift: [] };
    expect(typed.managerProbe).toBeUndefined();
    // Exercise the published declaration with a real compiler, not erased test-only types.
    const source = path.join(root, 'status.mts');
    const declaration = path.resolve(import.meta.dirname, '../../../src/installation/manager.mjs');
    writeFileSync(source, `import type { InstallationStatus } from ${JSON.stringify(declaration)};
      const status: InstallationStatus = ${JSON.stringify(typed)}; void status;`);
    const program = ts.createProgram([source], { noEmit: true, strict: true, skipLibCheck: true, types: [],
      module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext });
    expect(ts.getPreEmitDiagnostics(program).map(item => ts.flattenDiagnosticMessageText(item.messageText, '\n'))).toEqual([]);
  });
});
