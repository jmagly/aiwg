/**
 * Obsidian Storage Adapter
 *
 * Writes and reads markdown files in an Obsidian vault on disk. The
 * adapter is filesystem-shaped — Obsidian vaults are directories of
 * `.md` files plus a hidden `.obsidian/` config dir we never touch.
 *
 * About the official Obsidian CLI: as of Feb 2026 Obsidian ships an
 * official CLI for vault interactions. Its primary surface is opening
 * notes / running commands against a *running* Obsidian instance, not
 * arbitrary external file writes. Obsidian's own file watcher handles
 * picking up external markdown changes within a few seconds, so direct
 * fs writes work cleanly when Obsidian is closed and converge quickly
 * when it's open.
 *
 * What this adapter does:
 *   - Reads / writes / lists / deletes markdown files via fs
 *   - Optional CLI reachability probe (when `useCli: true`) — emits a
 *     one-time warning if the user opted into CLI mode but the
 *     `obsidian` binary is missing
 *   - Refuses paths that resolve into the vault's `.obsidian/` config
 *   - Forwards `WriteMeta.frontmatter` into the markdown's YAML
 *     frontmatter when provided
 *   - Does NOT implement `query()` — Obsidian's search is not exposed
 *     via the CLI as of research date
 *
 * @design @docs/storage/overview.md
 * @issue #934
 * @issue #957
 */

import { existsSync } from 'fs';
import { join, relative, resolve, sep } from 'path';
import { execSync } from 'child_process';
import type { ObsidianBackendConfig, StorageAdapter, StorageEntry, WriteMeta } from '../types.js';
import { pinContainedRoot, readContainedFile, writeContainedFile, deleteContainedFile, listContainedFiles, type ContainedRoot } from '../../utils/contained-filesystem.mjs';
import { realBeneath } from '../../utils/real-containment.js';

const OBSIDIAN_CONFIG_DIR = '.obsidian';

export class ObsidianAdapter implements StorageAdapter {
  /** Absolute path to the root the adapter writes into (vault[/folder]). */
  private readonly root: string;
  private store?: ContainedRoot;
  /** Absolute path to the vault — used to enforce the .obsidian/ guard. */
  private readonly vault: string;
  private readonly useCli: boolean;
  /** Cached result of the CLI reachability probe so we only warn once. */
  private cliWarned = false;

  constructor(config: ObsidianBackendConfig) {
    this.vault = resolve(expandHome(config.vault));
    this.root = config.folder ? join(this.vault, config.folder) : this.vault;
    this.useCli = config.useCli ?? true;
  }

  /**
   * Validate a subsystem-relative path. Rejects traversal, absolute
   * paths, backslashes, and any path that resolves into the vault's
   * `.obsidian/` config directory.
   */
  private async resolveSafe(relPath: string): Promise<void> {
    if (typeof relPath !== 'string' || relPath.length === 0) {
      throw new Error('storage(obsidian): path must be a non-empty string');
    }
    if (relPath.includes('\\')) {
      throw new Error(`storage(obsidian): backslash not allowed in path "${relPath}"`);
    }
    if (relPath.startsWith('/') || relPath.startsWith('~')) {
      throw new Error(`storage(obsidian): absolute paths not allowed: "${relPath}"`);
    }
    const segments = relPath.split('/');
    if (segments.some((s) => s === '..')) {
      throw new Error(`storage(obsidian): ".." traversal not allowed in "${relPath}"`);
    }

    const abs = resolve(this.root, relPath);

    // Must stay under root
    if ((abs !== this.root && !abs.startsWith(this.root + sep)) ||
      !await realBeneath(this.vault, this.root) || !await realBeneath(this.root, abs)) {
      throw new Error(`storage(obsidian): resolved path escapes folder root: "${relPath}"`);
    }
    // Must never enter .obsidian/
    const relFromVault = relative(this.vault, abs);
    if (
      relFromVault === OBSIDIAN_CONFIG_DIR ||
      relFromVault.startsWith(OBSIDIAN_CONFIG_DIR + sep) ||
      await realBeneath(join(this.vault, OBSIDIAN_CONFIG_DIR), abs)
    ) {
      throw new Error(
        `storage(obsidian): refusing to operate on .obsidian/ vault config (${relPath})`
      );
    }
  }

  async init(): Promise<void> {
    if (!existsSync(this.vault)) {
      throw new Error(`storage(obsidian): vault does not exist: ${this.vault}`);
    }
    await this.resolveSafe('.');
    if (this.useCli) this.probeCli();
  }

  /**
   * One-shot best-effort `obsidian --version` probe. We only warn
   * (never fail) — direct fs writes still work without the CLI.
   */
  private probeCli(): void {
    if (this.cliWarned) return;
    try {
      execSync('obsidian --version', {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 2000,
        killSignal: 'SIGKILL',
      });
    } catch {
      this.cliWarned = true;
      process.stderr.write(
        `storage(obsidian): CLI requested (useCli: true) but the \`obsidian\` binary was not found.\n` +
          `  AIWG will continue with direct file writes against the vault.\n` +
          `  Set "useCli": false in storage.config to suppress this warning.\n`
      );
    }
  }

  /**
   * Pin the content root once it exists. A root that is still missing is only
   * kept for a write, so one the operator creates later is not refused.
   */
  private async pin(write = false): Promise<ContainedRoot> {
    if (this.store) return this.store;
    const store = await pinContainedRoot(this.root, undefined, {
      createMissing: true, protectLocationPointer: false, rejectLinkedWrites: true,
    });
    if (store.identity || write) this.store ??= store;
    return this.store ?? store;
  }

  async read(path: string): Promise<string | null> {
    const store = await this.pin();
    await this.resolveSafe(path);
    return readContainedFile(store, path);
  }

  async write(path: string, content: string, meta?: WriteMeta): Promise<void> {
    const store = await this.pin(true);
    await this.resolveSafe(path);

    // Merge supplied frontmatter into the markdown payload (only when
    // there isn't already YAML frontmatter at the top — we don't want
    // to overwrite user-written frontmatter inadvertently).
    let body = content;
    if (meta?.frontmatter && Object.keys(meta.frontmatter).length > 0 && !startsWithFrontmatter(content)) {
      body = renderFrontmatter(meta.frontmatter) + content;
    }

    await writeContainedFile(store, path, body);
  }

  async list(prefix: string): Promise<StorageEntry[]> {
    if (typeof prefix !== 'string') {
      throw new Error('storage(obsidian): list prefix must be a string');
    }
    const store = await this.pin();
    await this.resolveSafe(prefix || '.');
    // Skip any .obsidian directory, not only the vault's own.
    return listContainedFiles(store, prefix, rel => rel.split('/').includes(OBSIDIAN_CONFIG_DIR));
  }

  async delete(path: string): Promise<void> {
    const store = await this.pin();
    await this.resolveSafe(path);
    await deleteContainedFile(store, path);
  }
}

function expandHome(p: string): string {
  if (p.startsWith('~/')) {
    const { homedir } = require('os') as typeof import('os');
    return join(homedir(), p.slice(2));
  }
  if (p === '~') {
    const { homedir } = require('os') as typeof import('os');
    return homedir();
  }
  return p;
}

function startsWithFrontmatter(content: string): boolean {
  // Obsidian frontmatter convention: starts with `---` on a line by itself
  return /^---\s*\r?\n/.test(content);
}

function renderFrontmatter(fm: Record<string, unknown>): string {
  const lines: string[] = ['---'];
  for (const [k, v] of Object.entries(fm)) {
    lines.push(`${k}: ${formatYamlScalar(v)}`);
  }
  lines.push('---', '');
  return lines.join('\n');
}

function formatYamlScalar(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean' || typeof v === 'number') return String(v);
  if (Array.isArray(v)) return '[' + v.map((x) => formatYamlScalar(x)).join(', ') + ']';
  if (typeof v === 'string') {
    // Quote strings containing YAML special characters
    if (/[:\#\n\r\t&*?{}\[\]|>'"%@`!,]/.test(v) || /^\s|\s$/.test(v) || v.length === 0) {
      return JSON.stringify(v);
    }
    return v;
  }
  return JSON.stringify(v);
}
