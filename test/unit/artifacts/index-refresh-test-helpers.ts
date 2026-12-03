/** Shared temporary HOME/workspace fixture for index refresh tests. */
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as boundedProcess from '../../../src/process/bounded-child-process.mjs';
import * as providerInventory from '../../../src/providers/provider-inventory.js';

export let root: string;
export let workspace: string;
export let state: string;
export const admitted = { gate: async () => ({ ok: true }) };

export function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

export function config(ws: string, graphs: Record<string, unknown> = {}): void {
  write(path.join(ws, '.aiwg/aiwg.config'), JSON.stringify({ index: { graphs } }));
}

export function snapshot(directory: string): Record<string, string> {
  const files: Record<string, string> = {};
  if (!fs.existsSync(directory)) return files;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'freshness.json') continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) Object.assign(files, snapshot(file));
    else files[file] = `${fs.statSync(file).mtimeMs}:${fs.readFileSync(file, 'base64')}`;
  }
  return files;
}

export function setupIndexRefresh(vi: typeof import('vitest').vi): void {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-index-refresh-'));
  workspace = path.join(root, 'workspace');
  state = path.join(root, 'state/aiwg');
  config(workspace);
  write(path.join(workspace, '.aiwg/requirements/UC-001.md'), '# Example\n\nAn indexed requirement.\n');
  write(path.join(workspace, 'src/example.ts'), 'export const example = 1;\n');
  for (const [key, value] of Object.entries({
    HOME: path.join(root, 'home'), XDG_STATE_HOME: path.join(root, 'state'),
    XDG_DATA_HOME: path.join(root, 'data'), XDG_CONFIG_HOME: path.join(root, 'config'),
  })) vi.stubEnv(key, value);
  fs.mkdirSync(process.env.HOME!, { recursive: true });
  vi.stubEnv('AIWG_MODEL_CATALOG_URL', '');
  vi.spyOn(boundedProcess, 'boundedExecFileSync').mockImplementation(() => { throw new Error('not installed'); });
  vi.spyOn(providerInventory, 'collectProviderInventory').mockImplementation(async projectDir => ({
    generatedAt: new Date().toISOString(), projectDir, providers: [], activeProvider: null, activeSource: 'none',
  }));
}

export function cleanupIndexRefresh(vi: typeof import('vitest').vi): void {
  process.exitCode = 0;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
}

