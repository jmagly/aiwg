// Canonical authorization schemas, fixture coverage and generated projection drift checks.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isEffectSchemaValid, type EffectSchemaName } from '../../../src/effects/schema.js';
import { loadSchemaCatalog } from '../../../src/schema/index.js';
const root = resolve(import.meta.dirname, '../../..');
const read = (path: string) => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
const authorities: Array<[EffectSchemaName, string, string, string]> = [
  ['authorizationApproval', 'effects', 'approval.', 'schemas/effects/AuthorizationApproval.v1.schema.json'],
  ['authorizationGrantV3', 'effects', 'grant-v3.', 'schemas/effects/AuthorizationGrant.v3.schema.json'],
  ['recordV2', 'effects', 'record-v2.', 'schemas/effects/EffectRecord.v2.schema.json'],
  ['authorizationBundleV2', 'effects', 'bundle-v2.', 'schemas/effects/AuthorizationBundle.v2.schema.json'],
  ['authorizationAdoptionPlan', 'policy', 'adoption-plan.', 'schemas/policy/AuthorizationAdoptionPlan.v1.schema.json'],
  ['keyRevocation', 'effects', 'key-revocation.', 'schemas/effects/EffectKeyRevocation.v1.schema.json'],
  ['authorizationGrantV2', 'effects', 'grant-v2.', 'schemas/effects/AuthorizationGrant.v2.schema.json'],
  ['hitlPolicy', 'policy', 'hitl-policy.', 'schemas/policy/HitlPolicy.v1.schema.json'],
  ['hitlAction', 'policy', 'hitl-action.', 'schemas/policy/HitlActionDescriptor.v1.schema.json'],
  ['hitlReceipt', 'policy', 'hitl-receipt.', 'schemas/policy/HitlReceipt.v1.schema.json'],
];
describe('authorization schema authorities', () => {
  for (const [schema, domain, prefix] of authorities) {
    for (const kind of ['valid', 'invalid']) {
      const directory = `test/fixtures/${domain}/${kind}`;
      const files = readdirSync(resolve(root, directory)).filter(name => name.startsWith(prefix));
      it(`${schema} has ${kind} fixtures`, () => expect(files.length).toBeGreaterThan(0));
      it.each(files)(`${schema} ${kind}: %s`, file => {
        expect(isEffectSchemaValid(schema, read(`${directory}/${file}`))).toBe(kind === 'valid');
      });
    }
  }
  it('publishes all authorization authorities with their valid and invalid fixtures', () => {
    const loaded = loadSchemaCatalog({ rootDir: root });
    expect(loaded.valid, JSON.stringify(loaded.diagnostics)).toBe(true);
    for (const [, , , path] of authorities) {
      const entry = loaded.catalog!.entries.find(e => e.artifact.authority.path === path)!;
      expect(entry.artifact.fixtures?.valid?.length).toBeGreaterThan(0);
      expect(entry.artifact.fixtures?.invalid?.length).toBeGreaterThan(0);
    }
  });
  it('keeps the editor config definitions equal to the canonical policy', () => {
    const canonical = read('schemas/policy/HitlPolicy.v1.schema.json');
    const editor = read('vscode-extension/schemas/aiwg.config.v1.json');
    for (const [name, value] of Object.entries(canonical.definitions)) expect(editor.definitions[name]).toEqual(value);
  });
  it('keeps generated TypeScript projections current', () => {
    execFileSync(process.execPath, ['tools/scripts/build-authorization-types.mjs', '--check'], {
      cwd: root, timeout: 30_000, stdio: 'pipe',
    });
  });
});
