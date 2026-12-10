#!/usr/bin/env node
// Schema-first TypeScript projections. Constraints such as patterns and bounds remain runtime checks.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const root = resolve(import.meta.dirname, '../..');
const read = path => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
const targets = [
  ['schemas/effects/AuthorizationGrant.v1.schema.json', 'AuthorizationGrantV1'],
  ['schemas/effects/AuthorizationGrant.v2.schema.json', 'AuthorizationGrantV2'],
  ['schemas/policy/HitlPolicy.v1.schema.json', 'HitlPolicy'],
  ['schemas/policy/HitlActionDescriptor.v1.schema.json', 'HitlAction'],
  ['schemas/policy/HitlReceipt.v1.schema.json', 'HitlReceipt'],
];
function type(schema, document, depth = 0) {
  if (schema === true) return 'unknown';
  if (schema === false) return 'never';
  if (schema.$ref) {
    if (!schema.$ref.startsWith('#/')) {
      if (schema.$ref.endsWith('#/$defs/binding')) return 'DecisionEffectBinding';
      if (schema.$ref.endsWith('#/$defs/effectId')) return 'string';
      throw new Error(`Unmapped external type: ${schema.$ref}`);
    }
    return type(schema.$ref.slice(2).split('/').reduce((v, k) => v[k], document), document, depth);
  }
  if ('const' in schema) return JSON.stringify(schema.const);
  if (schema.enum) return schema.enum.map(v => JSON.stringify(v)).join(' | ');
  const union = schema.oneOf ?? schema.anyOf;
  let base;
  switch (schema.type) {
    case 'string': case 'boolean': case 'null': base = schema.type; break;
    case 'integer': case 'number': base = 'number'; break;
    case 'array': base = `Array<${type(schema.items, document, depth)}>`; break;
    case 'object': {
      const props = Object.entries(schema.properties ?? {});
      if (!props.length) {
        base = `Record<string, ${schema.additionalProperties && typeof schema.additionalProperties === 'object'
          ? type(schema.additionalProperties, document, depth) : 'never'}>`;
        break;
      }
      const indent = '  '.repeat(depth + 1);
      base = `{\n${props.map(([key, value]) => `${indent}${JSON.stringify(key)}${schema.required?.includes(key) ? '' : '?'}: ${type(value, document, depth + 1)};`).join('\n')}\n${'  '.repeat(depth)}}`;
      break;
    }
    default: base = undefined;
  }
  // Branch required lists refer to the root's properties (v2 tier requirements).
  const branches = union?.map(branch => {
    if (!branch.required?.length) return type(branch, document, depth);
    const properties = Object.fromEntries(branch.required.map(key => [key, branch.properties?.[key] ?? document.properties[key]]));
    return type({ type: 'object', properties, required: branch.required }, document, depth);
  }).join(' | ');
  return base && branches ? `${base} & (${branches})` : base ?? (branches ? `(${branches})` : 'unknown');
}
const lines = [
  '// Schema projection; regenerate with node tools/scripts/build-authorization-types.mjs.',
  "import type { DecisionEffectBinding } from '../effects/decision-binding.js';", '',
];
for (const [path, name] of targets) {
  const schema = read(path);
  lines.push(`export type ${name} = ${type(schema, schema)};`, '');
  if (name === 'HitlPolicy') {
    for (const key of ['HitlProfile', 'HitlSelector', 'HitlTierCeiling']) {
      lines.push(`export type ${key} = ${type(schema.definitions[key], schema)};`, '');
    }
  }
}
const output = resolve(root, 'src/policy/hitl-schema-types.ts');
const bytes = `${lines.join('\n').trimEnd()}\n`;
if (process.argv.includes('--check')) {
  if (readFileSync(output, 'utf8') !== bytes) { console.error('Authorization schema types are stale'); process.exitCode = 1; }
} else writeFileSync(output, bytes);
