import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { validateRegistry } from '../../../../src/effects/host-registry/schema.mjs';
const root = new URL('../../../../', import.meta.url);
const read = (path: string) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const ajv = new Ajv2020({ strict: true, allErrors: true }); addFormats(ajv);
for (const domain of ['effects', 'policy', 'security']) for (const file of readdirSync(new URL(`schemas/${domain}/`, root)).filter(f => f.endsWith('.schema.json'))) {
  const schema = read(`schemas/${domain}/${file}`);
  if (schema.$schema?.includes('2020-12') && !ajv.schemas[schema.$id]) ajv.addSchema(schema);
}
const base = 'https://aiwg.io/schemas/effects/HostKeyRegistry.v1.schema.json';
const manifest = read('test/fixtures/host-registry/schema/manifest.json');
describe('authoritative v4 schema examples (shape validity is not qualification)', () => {
  it.each(manifest)('$file', ({ file, definition, schemaValid }: any) => {
    const id = definition === 'artifact-v2' ? 'https://aiwg.io/schemas/security/aiwg-artifact-verification-result.v2.schema.json'
      : definition === 'artifact-v1' ? 'https://aiwg.io/schemas/security/aiwg-artifact-verification-result.v1.schema.json'
      : definition === 'action-v2' ? 'https://aiwg.io/schemas/policy/HitlActionDescriptor.v2.schema.json'
      : `${base}#/$defs/${definition}`;
    const validate = ajv.getSchema(id);
    expect(validate, `validator for ${definition}`).toBeDefined();
    expect(validate!(read(`test/fixtures/host-registry/schema/${file}`)), JSON.stringify(validate!.errors)).toBe(schemaValid);
  });
  it.each(manifest.filter((x: any) => x.semanticFailure && x.definition === 'registry'))('semantically refuses $file', ({ file }: any) => {
    expect(() => validateRegistry(read(`test/fixtures/host-registry/schema/${file}`))).toThrow('REGISTRY_SEMANTIC_INVALID');
  });
});

it('keeps grant and delegation reapproval variants closed and requires their distinct evidence', () => {
  const validate = ajv.getSchema(`${base}#/$defs/reapproval`)!;
  const grant = { grantId: 'grant', effectId: 'effect', writer: 'writer', reason: 'root-replaced' };
  const delegation = { delegationId: 'new-delegation', reason: 'delegation-added', review: 'new-delegation: added; before null; after {...}' };
  expect(validate(grant)).toBe(true); expect(validate(delegation)).toBe(true);
  for (const invalid of [{ ...grant, delegationId: 'new' }, { ...delegation, grantId: 'grant' },
    { delegationId: 'new', reason: 'delegation-added' }, { ...delegation, reason: 'root-replaced' },
    { grantId: 'grant', writer: 'writer', reason: 'root-replaced' }]) expect(validate(invalid)).toBe(false);
});

it('H2 semantic schema independently forbids hardware routine bindings', () => {
  const registry = read('test/fixtures/host-registry/schema/valid-all-providers.json');
  expect(() => validateRegistry(registry)).not.toThrow();
  const provider = registry.providers.find((p: any) => p.kind === 'hardware');
  registry.projects[0].routine.custom = { providerRef: provider.id };
  expect(() => validateRegistry(registry)).toThrow('REGISTRY_SEMANTIC_INVALID');
});
