/**
 * Runtime validation of every effect ledger document against the committed
 * versioned schemas (`schemas/effects/*`). Compiled lazily, once per process.
 */

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020, { type ValidateFunction } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { integrityError } from './errors.js';

export const EFFECT_SCHEMA_IDS = Object.freeze({
  authorizationApproval: 'https://aiwg.io/schemas/effects/AuthorizationApproval.v1.schema.json',
  authorizationApprovalPayload: 'https://aiwg.io/schemas/effects/AuthorizationApproval.v1.schema.json#/$defs/payload',
  authorizationGrantV3: 'https://aiwg.io/schemas/authorization-grant.aiwg.io/v3',
  recordV2: 'https://aiwg.io/schemas/effects/EffectRecord.v2.schema.json',
  authorizationBundleV2: 'https://aiwg.io/schemas/effects/AuthorizationBundle.v2.schema.json',
  authorizationBundle: 'https://aiwg.io/schemas/effects/AuthorizationBundle.v1.schema.json',
  roleBundle: 'https://aiwg.io/schemas/policy/RoleBundle.v1.schema.json',
  decisionReconcile: 'https://aiwg.io/schemas/effects/EffectDecisionReconcile.v1.schema.json',
  decisionBinding: 'https://aiwg.io/schemas/effects/EffectDecisionReconcile.v1.schema.json#/$defs/binding',
  authorizationGrant: 'https://aiwg.io/schemas/authorization-grant.aiwg.io/v1',
  authorizationGrantV2: 'https://aiwg.io/schemas/authorization-grant.aiwg.io/v2',
  authorizationAdoptionPlan: 'https://aiwg.io/schemas/policy/AuthorizationAdoptionPlan.v1.schema.json',
  hitlPolicy: 'https://aiwg.io/schemas/policy/HitlPolicy.v1.schema.json',
  hitlAction: 'https://aiwg.io/schemas/policy/HitlActionDescriptor.v2.schema.json',
  hostRegistry: 'https://aiwg.io/schemas/effects/HostKeyRegistry.v1.schema.json',
  artifactTrustRoot: 'https://aiwg.io/schemas/security/aiwg-artifact-trust-root.v1.schema.json',
  hitlReceipt: 'https://aiwg.io/schemas/policy/HitlReceipt.v1.schema.json',
  record: 'https://aiwg.io/schemas/effects/EffectRecord.v1.schema.json',
  checkpoint: 'https://aiwg.io/schemas/effects/EffectCheckpoint.v1.schema.json',
  keyRevocation: 'https://aiwg.io/schemas/effects/EffectKeyRevocation.v1.schema.json',
  keyring: 'https://aiwg.io/schemas/effects/EffectKeyring.v1.schema.json',
  verifierResult: 'https://aiwg.io/schemas/effects/EffectVerifierResult.v1.schema.json',
} as const);

export type EffectSchemaName = keyof typeof EFFECT_SCHEMA_IDS;

const SCHEMA_FILES: Record<EffectSchemaName, string> = {
  authorizationBundleV2: 'AuthorizationBundle.v2.schema.json',
  recordV2: 'EffectRecord.v2.schema.json',
  authorizationGrantV3: 'AuthorizationGrant.v3.schema.json',
  authorizationApprovalPayload: 'AuthorizationApproval.v1.schema.json',
  authorizationApproval: 'AuthorizationApproval.v1.schema.json',
  authorizationBundle: 'AuthorizationBundle.v1.schema.json',
  roleBundle: '../policy/RoleBundle.v1.schema.json',
  decisionReconcile: 'EffectDecisionReconcile.v1.schema.json',
  decisionBinding: 'EffectDecisionReconcile.v1.schema.json',
  authorizationGrant: 'AuthorizationGrant.v1.schema.json',
  authorizationGrantV2: 'AuthorizationGrant.v2.schema.json',
  authorizationAdoptionPlan: '../policy/AuthorizationAdoptionPlan.v1.schema.json',
  hitlPolicy: '../policy/HitlPolicy.v1.schema.json',
  hitlAction: '../policy/HitlActionDescriptor.v2.schema.json',
  hostRegistry: 'HostKeyRegistry.v1.schema.json',
  artifactTrustRoot: '../security/aiwg-artifact-trust-root.v1.schema.json',
  hitlReceipt: '../policy/HitlReceipt.v1.schema.json',
  record: 'EffectRecord.v1.schema.json',
  checkpoint: 'EffectCheckpoint.v1.schema.json',
  keyRevocation: 'EffectKeyRevocation.v1.schema.json',
  keyring: 'EffectKeyring.v1.schema.json',
  verifierResult: 'EffectVerifierResult.v1.schema.json',
};

function packageRoot(start: string): string {
  let current = resolve(start);
  for (;;) {
    try {
      const pkg = JSON.parse(readFileSync(join(current, 'package.json'), 'utf8')) as { name?: string };
      // The release packager renames the installed package to `@aiwg/cli`.
      if (pkg.name === 'aiwg' || pkg.name === '@aiwg/cli') return current;
    } catch { /* keep walking */ }
    const parent = dirname(current);
    if (parent === current) throw new Error('effect ledger: could not locate the package root for schemas/effects');
    current = parent;
  }
}

let validators: Record<EffectSchemaName, ValidateFunction> | undefined;

function compiled(): Record<EffectSchemaName, ValidateFunction> {
  if (validators) return validators;
  const directory = join(packageRoot(dirname(fileURLToPath(import.meta.url))), 'schemas', 'effects');
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  addFormats(ajv);
  for (const file of new Set(Object.values(SCHEMA_FILES))) ajv.addSchema(JSON.parse(readFileSync(join(directory, file), 'utf8')) as object);
  const entries = (Object.keys(EFFECT_SCHEMA_IDS) as EffectSchemaName[]).map((name) => {
    const validate = ajv.getSchema(EFFECT_SCHEMA_IDS[name]);
    if (!validate) throw new Error(`effect ledger: schema ${name} did not compile`);
    return [name, validate] as const;
  });
  validators = Object.fromEntries(entries) as Record<EffectSchemaName, ValidateFunction>;
  return validators;
}

/** True when `value` conforms to the named versioned schema. */
export function isEffectSchemaValid(name: EffectSchemaName, value: unknown): boolean {
  return compiled()[name](value) === true;
}

/** Instance paths of schema violations, without echoing instance values. */
export function effectSchemaErrors(name: EffectSchemaName, value: unknown): string[] {
  const validate = compiled()[name];
  if (validate(value)) return [];
  return (validate.errors ?? []).map(error => `${error.instancePath || '/'} ${error.keyword}`);
}

/** Refuse a document that does not conform; the reason names the schema only. */
export function assertEffectSchema(name: EffectSchemaName, value: unknown): void {
  if (!isEffectSchemaValid(name, value)) throw integrityError(`schema-invalid:${name}`, `Effect ledger ${name} document does not conform to its versioned schema`);
}
