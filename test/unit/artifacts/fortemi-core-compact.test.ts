import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { compactPrebuiltExport, readPrebuiltExport, COMPACT_PREBUILT_SCHEMA } from '../../../src/artifacts/fortemi-core-compact.js';
import { consumeFortemiCoreExport, getFortemiCorePrebuiltStatus } from '../../../src/artifacts/fortemi-core-sync.js';
import { loadFortemiCoreExport, queryFortemiCoreAiwgDiscovery } from '../../../src/artifacts/fortemi-core-query-adapter.js';
import { measurePrebuiltSize } from '../../../tools/lint/lib/fortemi-prebuilt-size.mjs';
import { validateFortemiFiles } from '../../../src/resources/fortemi-files.js';
import { frameworkSourceDigest } from '../../../src/artifacts/framework-source-digest.js';
import type { AiwgFortemiIndexExport } from '../../../src/artifacts/browser-export.js';

const repo = path.resolve(import.meta.dirname, '../../..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-compact-'));
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const current = JSON.parse(fs.readFileSync(path.join(repo, 'prebuilt/fortemi-core/framework/aiwg-fortemi-index-v2.json'), 'utf8'));
const expanded = readPrebuiltExport(current);
const matrix = JSON.parse(fs.readFileSync(path.join(repo, 'test/fixtures/artifacts/release-discovery-matrix.json'), 'utf8'));

function files(value: unknown, directory: string) {
  fs.mkdirSync(directory, { recursive: true });
  const text = JSON.stringify(value);
  const manifest = JSON.stringify({ schema_version: 'aiwg.fortemi.prebuilt.v1', backend: 'fortemi-core', graph: 'framework',
    export_path: 'aiwg-fortemi-index-v2.json', export_schema_version: (value as AiwgFortemiIndexExport).schema_version,
    export_checksum: digest(text), item_count: expanded.items.length,
    package_version: 'test', source_digest: 'test' });
  const exportPath = path.join(directory, 'aiwg-fortemi-index-v2.json');
  const manifestPath = path.join(directory, 'manifest.json');
  fs.writeFileSync(exportPath, text);
  fs.writeFileSync(manifestPath, manifest);
  return { exportPath, manifestPath, exportSha256: digest(text), exportSize: Buffer.byteLength(text),
    manifestSha256: digest(manifest), manifestSize: Buffer.byteLength(manifest) };
}

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('compact prebuilt Fortemi storage', () => {
  it('preserves every record value and cuts the same release corpus by at least 25%', () => {
    const compact = compactPrebuiltExport(expanded);
    expect(compact.schema_version).toBe(COMPACT_PREBUILT_SCHEMA);
    expect(readPrebuiltExport(JSON.parse(JSON.stringify(compact)))).toEqual(expanded);
    expect(Buffer.byteLength(JSON.stringify(compact))).toBeLessThanOrEqual(Buffer.byteLength(JSON.stringify(expanded)) * 0.75);
    expect(compactPrebuiltExport(expanded)).toEqual(compact);
  });

  it('escapes literal marker keys, numeric values, empty arrays and arbitrary retained metadata', () => {
    const value = structuredClone(expanded);
    value.items = value.items.slice(0, 2);
    const literal = { $s: 0, $o: { $s: -1 }, empty: [], n: 12, flag: false, nothing: null };
    value.items[0].search!.frontmatter = literal;
    expect(readPrebuiltExport(compactPrebuiltExport(value))).toEqual(value);
    expect(readPrebuiltExport(value)).toBe(value);
  });

  it.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1, '0', null, 999_999])('rejects invalid string reference %j', (index) => {
    const compact = compactPrebuiltExport(expanded);
    compact.items = [{ title: { $s: index } }] as typeof compact.items;
    expect(() => readPrebuiltExport(compact)).toThrow(/string reference/);
  });

  it('rejects malformed tables and marker objects', () => {
    const compact = compactPrebuiltExport(expanded);
    expect(() => readPrebuiltExport({ ...compact, strings: [1] })).toThrow(/tables/);
    expect(() => readPrebuiltExport({ ...compact, items: {} })).toThrow(/tables/);
    expect(() => readPrebuiltExport({ ...compact, items: [{ $o: [] }] })).toThrow(/literal object/);
    expect(() => readPrebuiltExport({ ...compact, items: [{ $s: 0, extra: 1 }] })).toThrow(/string reference/);
  });

  it('loads both old and compact shapes through checksum and signed-file readers', () => {
    for (const [index, value] of [expanded, compactPrebuiltExport(expanded)].entries()) {
      const paths = files(value, path.join(root, String(index)));
      expect(consumeFortemiCoreExport(paths.exportPath, paths.exportSha256)).toEqual(expanded);
      expect(loadFortemiCoreExport(root, 'framework', paths)).toEqual({ exported: expanded });
      expect(() => validateFortemiFiles(fs.readFileSync(paths.manifestPath), fs.readFileSync(paths.exportPath))).not.toThrow();
      expect(() => consumeFortemiCoreExport(paths.exportPath, 'wrong')).toThrow(/checksum/);
      fs.appendFileSync(paths.exportPath, ' ');
      expect(loadFortemiCoreExport(root, 'framework', paths).reason).toMatch(/size/);
      expect(() => validateFortemiFiles(fs.readFileSync(paths.manifestPath), fs.readFileSync(paths.exportPath)))
        .toThrow(/checksum/);
    }
  });

  it('validates compact packaged status and detects manifest/schema mismatch', () => {
    const packageRoot = path.join(root, 'package');
    const paths = files(compactPrebuiltExport(expanded), path.join(packageRoot, 'prebuilt/fortemi-core/framework'));
    fs.writeFileSync(path.join(packageRoot, 'package.json'), '{"version":"test"}');
    const identity = JSON.parse(fs.readFileSync(paths.manifestPath, 'utf8'));
    identity.source_digest = frameworkSourceDigest(packageRoot, false);
    fs.writeFileSync(paths.manifestPath, JSON.stringify(identity));
    expect(getFortemiCorePrebuiltStatus('framework', packageRoot)).toMatchObject({ built: true, stale: false });
    const manifest = JSON.parse(fs.readFileSync(paths.manifestPath, 'utf8'));
    manifest.export_schema_version = 'aiwg.fortemi.index.export.v2';
    fs.writeFileSync(paths.manifestPath, JSON.stringify(manifest));
    expect(getFortemiCorePrebuiltStatus('framework', packageRoot).reason).toMatch(/schema/);
  });

  it('keeps identical ordered top-3 paths and scores for every release-discovery query', async () => {
    const oldPaths = files(expanded, path.join(root, 'old'));
    const newPaths = files(compactPrebuiltExport(expanded), path.join(root, 'compact'));
    for (const testCase of matrix.cases) {
      const options = { graph: 'framework' as const, text: testCase.phrase, types: testCase.type_filter, limit: 3 };
      const oldResult = await queryFortemiCoreAiwgDiscovery(root, { ...options, sourcePaths: oldPaths });
      const newResult = await queryFortemiCoreAiwgDiscovery(root, { ...options, sourcePaths: newPaths });
      expect(oldResult.reason, testCase.phrase).toBeUndefined();
      expect(oldResult.results.length, testCase.phrase).toBeGreaterThan(0);
      expect(newResult, testCase.phrase).toEqual(oldResult);
    }
  }, 120_000);

  it('reports stored field and bundle bytes with shared table overhead explicit', () => {
    const report = measurePrebuiltSize(current, expanded);
    expect(Object.values(report.bundles).reduce((sum: number, row: any) => sum + row.items, 0)).toBe(expanded.items.length);
    expect(report.bundles['frameworks/cicd-complete'].items).toBeGreaterThan(0);
    expect(report.bundles['extensions/overview.md']).toBeUndefined();
    expect(report.bundles.docs.items).toBeGreaterThan(0);
    expect(report.fields.search).toBeGreaterThan(0);
    expect(report.sharedTableBytes).toBeGreaterThan(0);
    expect(report.bytes).toBe(Buffer.byteLength(JSON.stringify(current)));
  });
});
