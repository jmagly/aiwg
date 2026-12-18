#!/usr/bin/env node
// Schema-first TypeScript projections. Constraints such as patterns and bounds remain runtime checks.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const root = resolve(import.meta.dirname, '../..');
const read = path => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
const targets = [
  ['schemas/policy/AuthorizationAdoptionPlan.v1.schema.json', 'AuthorizationAdoptionPlan'],
  ['schemas/effects/AuthorizationGrant.v1.schema.json', 'AuthorizationGrantV1'],
  ['schemas/effects/AuthorizationGrant.v2.schema.json', 'AuthorizationGrantV2'],
  ['schemas/effects/AuthorizationApproval.v1.schema.json', 'AuthorizationApproval'],
  ['schemas/effects/AuthorizationGrant.v3.schema.json', 'AuthorizationGrantV3'],
  ['schemas/policy/HitlPolicy.v1.schema.json', 'HitlPolicy'],
  ['schemas/policy/HitlActionDescriptor.v2.schema.json', 'HitlAction'],
  ['schemas/policy/HitlReceipt.v1.schema.json', 'HitlReceipt'],
];
function type(schema, document, depth = 0) {
  if (schema === true) return 'unknown';
  if (schema === false) return 'never';
  if (schema.$ref) {
    if (!schema.$ref.startsWith('#/')) {
      if (schema.$ref.endsWith('#/$defs/binding')) return 'DecisionEffectBinding';
      if (schema.$ref.endsWith('HostKeyRegistry.v1.schema.json#/$defs/id')) return 'string';
      if (schema.$ref.endsWith('#/$defs/effectId')) return 'string';
      if (schema.$ref.endsWith('HostKeyRegistry.v1.schema.json#/$defs/policyRenewal')) return 'HostPolicyRenewal';
      if (schema.$ref.endsWith('AuthorizationApproval.v1.schema.json')) return 'AuthorizationApproval';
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
  "import type { HostPolicyRenewal } from '../effects/host-registry/schema-types.js';", '',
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

// The editor embeds canonical policy definitions; keep this projection on the same generator.
const editorPath = resolve(root, 'vscode-extension/schemas/aiwg.config.v1.json');
const editorBytes = readFileSync(editorPath, 'utf8');
const editor = JSON.parse(editorBytes);
const policy = read('schemas/policy/HitlPolicy.v1.schema.json');
const changed = Object.entries(policy.definitions).filter(([name, definition]) =>
  JSON.stringify(editor.definitions[name]) !== JSON.stringify(definition));
if (checkOnlyEditor()) {
  if (changed.length) { console.error('Authorization editor schema projection is stale'); process.exitCode = 1; }
} else if (changed.length) {
  let projected = editorBytes;
  for (const [name, definition] of changed) {
    const marker = `    "${name}": `;
    const start = projected.indexOf(marker);
    const replacement = marker + JSON.stringify(definition);
    if (start < 0) {
      const at = projected.indexOf('  "definitions": {') + '  "definitions": {'.length;
      projected = projected.slice(0, at) + '\n' + replacement + ',' + projected.slice(at);
      continue;
    }
    let end = start + marker.length, depth = 0, quoted = false, escaped = false;
    for (; end < projected.length; end++) {
      const c = projected[end];
      if (escaped) { escaped = false; continue; }
      if (quoted && c === '\\') { escaped = true; continue; }
      if (c === '"') { quoted = !quoted; continue; }
      if (quoted) continue;
      if (c === '{' || c === '[') depth++;
      if ((c === '}' || c === ']') && --depth === 0) { end++; break; }
    }
    projected = projected.slice(0, start) + replacement + projected.slice(end);
  }
  writeFileSync(editorPath, projected);
}
function checkOnlyEditor() { return process.argv.includes('--check'); }
