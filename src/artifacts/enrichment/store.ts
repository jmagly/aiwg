/**
 * Semantic enrichment sidecar store.
 *
 * Storage:
 *   .aiwg/index/semantic/<sanitized-id>.json
 *
 * IDs use a `v2~` prefix and reversible percent encoding. Legacy filenames
 * cannot contain `~`, so they are ignored as cache misses rather than guessed.
 * Regenerate legacy entries, or remove them with `aiwg index enrich --reset`.
 *
 * @implements #1204
 */

import {
  createHash,
} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { EnrichmentSummary, SemanticFields } from './types.js';

const SEMANTIC_ROOT_DEFAULT = '.aiwg/index/semantic';
const ID_PREFIX = 'v2~';

export function resolveSemanticRoot(cwd: string = process.cwd()): string {
  return join(cwd, SEMANTIC_ROOT_DEFAULT);
}

export function sanitizeId(id: string): string {
  return ID_PREFIX + encodeURIComponent(id).replace(/[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function entryPath(root: string, id: string): string {
  return join(root, `${sanitizeId(id)}.json`);
}

export function has(root: string, id: string): boolean {
  return existsSync(entryPath(root, id));
}

export function get(root: string, id: string): SemanticFields {
  const file = entryPath(root, id);
  if (!existsSync(file)) throw new Error(`No enrichment for: ${id}`);
  return JSON.parse(readFileSync(file, 'utf-8')) as SemanticFields;
}

export function put(root: string, id: string, fields: SemanticFields): string {
  mkdirSync(root, { recursive: true });
  const file = entryPath(root, id);
  writeFileSync(file, JSON.stringify(fields, null, 2), 'utf-8');
  return file;
}

export function remove(root: string, id: string): boolean {
  const file = entryPath(root, id);
  if (!existsSync(file)) return false;
  rmSync(file);
  return true;
}

/** Drop ALL enrichment data — implements `aiwg index enrich --reset`. */
export function reset(root: string): { removed: number } {
  if (!existsSync(root)) return { removed: 0 };
  const before = readdirSync(root).filter((f) => f.endsWith('.json'));
  rmSync(root, { recursive: true, force: true });
  return { removed: before.length };
}

/** Compute the content hash that would be stored as `enrichedHash`. */
export function computeContentHash(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

/** List all enrichment entries with staleness flag (caller supplies current hashes). */
export function list(
  root:           string,
  currentHashes:  Record<string, string>,
  now:            Date = new Date(),
): EnrichmentSummary[] {
  if (!existsSync(root)) return [];
  const out: EnrichmentSummary[] = [];
  for (const file of readdirSync(root)) {
    if (!file.endsWith('.json')) continue;
    const encoded = file.slice(0, -5);
    if (!encoded.startsWith(ID_PREFIX)) continue;
    let id: string;
    let fields: SemanticFields;
    try {
      id = decodeURIComponent(encoded.slice(ID_PREFIX.length));
      if (sanitizeId(id) !== encoded) continue;
      fields = JSON.parse(readFileSync(join(root, file), 'utf-8')) as SemanticFields;
    } catch {
      continue;
    }
    const ageDays = Math.max(
      0,
      Math.floor((now.getTime() - new Date(fields.enrichedAt).getTime()) / 86_400_000),
    );
    const currentHash = currentHashes[id];
    const isStale = currentHash !== undefined && currentHash !== fields.enrichedHash;
    out.push({
      artifactId:    id,
      enrichedAt:    fields.enrichedAt,
      enrichedHash:  fields.enrichedHash,
      symbolCount:   fields.declaredSymbols.length,
      citationCount: fields.citations.length,
      ageDays,
      isStale,
    });
  }
  return out.sort((a, b) => a.artifactId.localeCompare(b.artifactId));
}
