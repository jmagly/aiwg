import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { compactPrebuiltExport, readPrebuiltExport } from '../../../src/artifacts/fortemi-core-compact.js';
import { validateFortemiFiles } from '../../../src/resources/fortemi-files.js';

const stored = JSON.parse(fs.readFileSync(path.resolve('prebuilt/fortemi-core/framework/aiwg-fortemi-index-v2.json'), 'utf8'));
const old = readPrebuiltExport(stored);

function bytes(value: unknown): Buffer { return Buffer.from(JSON.stringify(value)); }
function fixture(value: any) {
  const data = bytes(value);
  return { data, manifest: { schema_version: 'aiwg.fortemi.prebuilt.v1', backend: 'fortemi-core', graph: 'framework',
    export_path: 'aiwg-fortemi-index-v2.json', export_schema_version: value.schema_version,
    item_count: value.items.length, export_checksum: createHash('sha256').update(data).digest('hex') } };
}

describe('offline validation of signed Fortemi resource payloads', () => {
  it.each(['old', 'compact'])('accepts the %s shape without changing signed bytes', (shape) => {
    const { data, manifest } = fixture(shape === 'old' ? old : compactPrebuiltExport(old));
    expect(() => validateFortemiFiles(bytes(manifest), data)).not.toThrow();
    expect(() => validateFortemiFiles(bytes(manifest), Buffer.concat([data, Buffer.from(' ')]))).toThrow(/checksum/);
  });

  it.each([
    ['schema_version', 'unsupported'], ['backend', 'other'], ['graph', 'other'],
    ['export_path', '../export.json'], ['export_schema_version', 'future'],
    ['export_checksum', 'invalid'], ['item_count', -1],
  ])('rejects invalid manifest %s', (field, value) => {
    const { data, manifest } = fixture(stored);
    expect(() => validateFortemiFiles(bytes({ ...manifest, [field]: value }), data)).toThrow();
  });

  it('requires the stored schema to match the nested manifest', () => {
    const { data, manifest } = fixture(stored);
    expect(() => validateFortemiFiles(bytes({ ...manifest, export_schema_version: 'aiwg.fortemi.index.export.v2' }), data)).toThrow(/schema_version/);
  });

  it.each(['graph', 'count', 'chunks', 'reference'])('rejects malformed compact payload: %s', (kind) => {
    const compact = compactPrebuiltExport(old);
    if (kind === 'graph') compact.source = { ...compact.source, graph: 'project' };
    if (kind === 'chunks') (compact.items[0] as any).chunks = [{ text: 'must not ship' }];
    if (kind === 'reference') (compact.items[0] as any).text = { $s: compact.strings.length };
    const { data, manifest } = fixture(compact);
    if (kind === 'count') manifest.item_count++;
    expect(() => validateFortemiFiles(bytes(manifest), data)).toThrow();
  });
});
