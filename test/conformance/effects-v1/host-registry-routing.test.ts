// Every host fixture has one explicit route to a closed definition; dependencies stay catalog-owned.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { compileSchemaCatalog, SchemaResolver } from '../../../src/schema/index.js';
const rootDir = process.cwd();
const read = (file: string) => JSON.parse(readFileSync(resolve(rootDir, file), 'utf8'));
const directory = 'test/fixtures/host-registry/schema';
const routes: Array<{ file: string; definition: string; schemaValid: boolean }> = read(`${directory}/manifest.json`);
const catalog = read('schemas/catalog/catalog.json');
const domains = catalog.domains.map((file: string) => read(`schemas/catalog/${file}`));
const compiled = compileSchemaCatalog(catalog, domains, { rootDir, inventoryRoots: [] });
if (!compiled.valid) throw new Error(JSON.stringify(compiled.diagnostics));
const resolver = new SchemaResolver(compiled.catalog!, { rootDir });
const ajv = new Ajv2020({ strict: true, allErrors: true }); addFormats(ajv);
for (const entry of resolver.list()) {
  if (entry.artifact.format === 'json-schema' && entry.artifact.dialect?.includes('2020-12') && entry.artifact.authority.path) {
    ajv.addSchema(read(entry.artifact.authority.path), entry.artifact.id);
  }
}
const external: Record<string, string> = {
  'artifact-v1': 'https://aiwg.io/schemas/security/aiwg-artifact-verification-result.v1.schema.json',
  'artifact-v2': 'https://aiwg.io/schemas/security/aiwg-artifact-verification-result.v2.schema.json',
  'action-v2': 'https://aiwg.io/schemas/policy/HitlActionDescriptor.v2.schema.json',
};
describe('host registry catalog fixture routing', () => {
  it('routes every host fixture exactly once, including newly added examples', () => {
    const files = readdirSync(resolve(rootDir, directory)).filter(file => file.endsWith('.json') && file !== 'manifest.json').sort();
    expect(routes.map(route => route.file).sort()).toEqual(files);
    expect(new Set(routes.map(route => route.file)).size).toBe(routes.length);
  });
  it.each(routes)('$file routes to $definition', ({ file, definition, schemaValid }) => {
    const schemaId = external[definition] ?? `https://aiwg.io/schemas/effects/HostKeyRegistry.v1.schema.json#/$defs/${definition}`;
    const check = ajv.getSchema(schemaId);
    expect(check, schemaId).toBeDefined();
    expect(check!(read(`${directory}/${file}`)), JSON.stringify(check!.errors)).toBe(schemaValid);
  });
});
