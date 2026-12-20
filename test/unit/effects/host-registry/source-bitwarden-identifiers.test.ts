// Semantic UUID validation is independent of the schema's identical constraint.
import { expect, it, vi } from 'vitest';
import { manager } from '../../../fixtures/effects/key-source-inputs.js';
import { emptyRegistry } from '../../../../src/effects/host-registry/operation.js';
import { validateRegistry } from '../../../../src/effects/host-registry/schema.mjs';
vi.mock('ajv/dist/2020.js', async importOriginal => {
  const actual = await importOriginal<typeof import('ajv/dist/2020.js')>();
  return { ...actual, default: class extends actual.default {
    getSchema(id: string): any {
      if (id.endsWith('HostKeyRegistry.v1.schema.json#/$defs/registry')) return () => true;
      return super.getSchema(id);
    }
  } };
});
it.each(['itemId', 'userId'])('L4 semantic validator rejects a Bitwarden %s name when shape checks are bypassed', field => {
  const provider = manager('bitwarden'), registry = emptyRegistry(); registry.providers = [provider];
  registry.tools = [{ id: 'bw', path: '/usr/bin/bw', digest: `sha256:${'1'.repeat(64)}`, version: 'synthetic', ownerUid: 0, mode: 493, dependencies: [] }];
  registry.credentialInputs = [{ id: 'bw-session', kind: 'native', toolRef: 'bw', service: 'aiwg.effect-signing.inputs', account: 'input/bw-session' }];
  expect(() => validateRegistry(registry)).not.toThrow();
  (provider as any)[field] = 'signing-item-name';
  expect(() => validateRegistry(registry)).toThrow('REGISTRY_SEMANTIC_INVALID');
});
