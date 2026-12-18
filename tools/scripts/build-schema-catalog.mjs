#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { importImpl } from '../_resolve-impl.mjs';

const { boundedExecFileSync } = await importImpl(import.meta.url, 'process/bounded-child-process.mjs');

const root = resolve(import.meta.dirname, '../..');
const output = resolve(root, 'schemas/catalog/domains/repository-json-schemas.json');
const checkOnly = process.argv.includes('--check');
function explicitlyCatalogedPaths() {
  const domainsDir = resolve(root, 'schemas/catalog/domains');
  const paths = new Set();
  for (const filename of readdirSync(domainsDir).filter(name => name.endsWith('.json') && name !== 'repository-json-schemas.json').sort()) {
    const manifest = JSON.parse(readFileSync(resolve(domainsDir, filename), 'utf8'));
    for (const artifact of manifest.artifacts ?? []) {
      if (artifact.authority?.kind === 'canonical' && typeof artifact.authority.path === 'string') paths.add(artifact.authority.path);
      for (const projection of artifact.projections ?? []) if (typeof projection.path === 'string') paths.add(projection.path);
    }
  }
  return paths;
}

function trackedSchemas() {
  const explicit = explicitlyCatalogedPaths();
  return boundedExecFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', '*.schema.json'], 'quick', { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter((path, index, paths) => path && paths.indexOf(path) === index)
    .filter(path => !path.startsWith('schemas/catalog/'))
    .filter(path => !explicit.has(path))
    .sort()
    .map(path => resolve(root, path));
}

// Keep new effect versions in the domain used by the ledger's closed resolver.
// Updating the repository-wide inventory alone leaves EffectRecord's refs unroutable.
function authorizationDomain() {
  const filename = resolve(root, 'schemas/catalog/domains/effects.json');
  const domain = JSON.parse(readFileSync(filename, 'utf8'));
  const specs = [
    ['schemas/effects/HostIsolationQualification.v1.schema.json', 'effects.host-isolation-qualification', '1.0.0'],
    ['schemas/effects/HostKeyRegistry.v1.schema.json', 'effects.host-key-registry', '1.0.0'],
    ['schemas/effects/AuthorizationBundle.v1.schema.json', 'effects.authorization-bundle', '1.0.0'],
    ['schemas/policy/RoleBundle.v1.schema.json', 'effects.role-bundle', '1.0.0'],
    ['schemas/effects/AuthorizationGrant.v2.schema.json', 'effects.authorization-grant-v2', '2.0.0'],
    ['schemas/effects/AuthorizationGrant.v3.schema.json', 'effects.authorization-grant-v3', '3.0.0'],
    ['schemas/effects/AuthorizationApproval.v1.schema.json', 'effects.authorization-approval', '1.0.0'],
    ['schemas/effects/EffectRecord.v2.schema.json', 'effects.record-v2', '2.0.0'],
    ['schemas/effects/AuthorizationBundle.v2.schema.json', 'effects.authorization-bundle-v2', '2.0.0'],
    ['schemas/effects/EffectKeyRevocation.v1.schema.json', 'effects.key-revocation', '1.0.0'],
  ];
  const legacy = domain.artifacts.find(entry => entry.logicalName === 'effects.authorization-grant');
  const artifacts = domain.artifacts.filter(entry => !specs.some(([, name]) => entry.logicalName === name));
  for (const [authority, logicalName, version] of specs) {
    const schema = JSON.parse(readFileSync(resolve(root, authority), 'utf8'));
    artifacts.push({ ...legacy, logicalName, id: schema.$id, version,
      authority: { kind: 'canonical', path: authority }, ...authorizationMetadata(authority) });
  }
  const rendered = `${JSON.stringify({ ...domain, artifacts }, null, 2)}\n`;
  if (checkOnly) {
    if (readFileSync(filename, 'utf8') !== rendered) {
      console.error(`${repositoryPath(filename)} is stale; run npm run schema:catalog.`);
      process.exitCode = 1;
    }
  } else writeFileSync(filename, rendered);
}

function repositoryPath(path) {
  return relative(root, path).split(sep).join('/');
}

function preference(path) {
  if (path.startsWith('schemas/')) return 0;
  if (path.startsWith('src/')) return 1;
  if (path.startsWith('agentic/code/frameworks/') || path.startsWith('agentic/code/addons/') || path.startsWith('agentic/code/extensions/')) return 2;
  if (path.startsWith('apps/')) return 3;
  if (path.startsWith('agentic/code/plugins/')) return 4;
  return 5;
}

function ownerFor(path) {
  const segments = path.split('/');
  if (segments[0] === 'schemas') return segments[1] ? `schema-${segments[1]}` : 'schema-core';
  if (segments[0] === 'agentic') return segments[3] ? `bundle-${segments[3]}` : 'agentic-frameworks';
  if (segments[0] === 'apps') return `app-${segments[1] ?? 'unknown'}`;
  if (segments[0] === 'src') return `runtime-${segments[1] ?? 'core'}`;
  return 'aiwg-maintainers';
}

function logicalName(path) {
  return path.replace(/\.schema\.json$/u, '').replace(/[^a-zA-Z0-9]+/gu, '.').replace(/^\.|\.$/gu, '').toLowerCase();
}

function versionFor(path, schema) {
  const source = `${path} ${schema.$id ?? ''}`;
  const semver = source.match(/(?:^|[/.@_-])v?(\d+)\.(\d+)\.(\d+)(?:$|[/.@_-])/u);
  if (semver) return `${semver[1]}.${semver[2]}.${semver[3]}`;
  const major = source.match(/(?:^|[/.@_-])v(\d+)(?:$|[/.@_-])/u);
  return major ? `${major[1]}.0.0` : '1.0.0';
}

authorizationDomain();
const records = trackedSchemas().map(path => {
  const repoPath = repositoryPath(path);
  const schema = JSON.parse(readFileSync(path, 'utf8'));
  return { path: repoPath, schema, digest: `sha256:${createHash('sha256').update(readFileSync(path)).digest('hex')}` };
});

const byId = new Map();
for (const record of records) {
  const id = record.schema.$id;
  if (typeof id !== 'string' || id.length === 0) throw new Error(`${record.path} has no $id`);
  const values = byId.get(id) ?? [];
  values.push(record);
  byId.set(id, values);
}

// New authorization authorities carry their consumers and fixture registrations in
// the generated inventory; domain catalog JSON is never edited by hand.
function authorizationMetadata(path) {
  if (path === 'schemas/effects/HostIsolationQualification.v1.schema.json') {
    const directory = 'test/fixtures/host-registry/isolation-qualification';
    return { fixtures: { valid: [`${directory}/valid-refusal.json`, `${directory}/valid-shape-only-success.json`],
      invalid: ['invalid-environmentCleared.json', 'invalid-noCredentials.json',
        'invalid-noRepositoryMetadata.json', 'invalid-success-without-assertions.json'].map(file => `${directory}/${file}`) },
    consumers: [{ id: 'host-isolation-qualification', boundary: 'Named host lane public qualification record', path: 'tools/testing/host-isolation-qualification.mjs' }] };
  }
  if (path === 'schemas/effects/HostKeyRegistry.v1.schema.json') {
    const directory = 'test/fixtures/host-registry/schema';
    const manifest = JSON.parse(readFileSync(resolve(root, directory, 'manifest.json'), 'utf8'));
    const registry = manifest.filter(entry => entry.definition === 'registry');
    return {
      dependencies: [{ id: 'https://aiwg.io/schemas/security/aiwg-artifact-trust-root.v1.schema.json' }],
      fixtures: Object.fromEntries(['valid', 'invalid'].map(kind => [kind, registry
        .filter(entry => entry.schemaValid === (kind === 'valid')).map(entry => `${directory}/${entry.file}`)])),
      consumers: [{ id: 'host-registry', boundary: 'Closed host authority reader', path: 'src/effects/host-registry/schema.mjs' }],
    };
  }
  const specs = {
    'schemas/effects/AuthorizationApproval.v1.schema.json': ['effects', 'approval.', 'src/effects/authorization-approval.ts'],
    'schemas/effects/AuthorizationGrant.v3.schema.json': ['effects', 'grant-v3.', 'src/effects/authorization-grant.ts'],
    'schemas/effects/EffectRecord.v2.schema.json': ['effects', 'record-v2.', 'src/effects/records.ts'],
    'schemas/effects/AuthorizationBundle.v2.schema.json': ['effects', 'bundle-v2.', 'src/effects/authorization-bundle-verifier.ts'],
    'schemas/effects/AuthorizationBundle.v1.schema.json': ['effects', 'bundle.', 'src/effects/authorization-bundle-verifier.ts'],
    'schemas/policy/RoleBundle.v1.schema.json': ['effects', 'role-bundle.', 'src/roles/bundle.ts'],
    'schemas/effects/EffectKeyRevocation.v1.schema.json': ['effects', 'key-revocation.', 'src/effects/key-revocation.ts'],
    'schemas/effects/AuthorizationGrant.v2.schema.json': ['effects', 'grant-v2.', 'src/effects/authorization-grant.ts'],
    'schemas/policy/AuthorizationAdoptionPlan.v1.schema.json': ['policy', 'adoption-plan.', 'src/policy/authorization-adoption-plan.ts'],
    'schemas/policy/HitlPolicy.v1.schema.json': ['policy', 'hitl-policy.', 'src/policy/hitl-validation.ts'],
    'schemas/policy/HitlActionDescriptor.v1.schema.json': ['policy', 'hitl-action.', 'src/policy/hitl.ts'],
    'schemas/policy/HitlReceipt.v1.schema.json': ['policy', 'hitl-receipt.', 'src/policy/hitl-consume.ts'],
  };
  const spec = specs[path];
  if (!spec) return {};
  const [domain, prefix, consumer] = spec;
  const fixtures = Object.fromEntries(['valid', 'invalid'].map(kind => {
    const dir = `test/fixtures/${domain}/${kind}`;
    return [kind, readdirSync(resolve(root, dir)).filter(name => name.startsWith(prefix) && name.endsWith('.json'))
      .sort().map(name => `${dir}/${name}`)];
  }));
  return { fixtures, consumers: [{ id: logicalName(path), boundary: 'Schema-first authorization validation', path: consumer }] };
}

const artifacts = [...byId.entries()].map(([id, values]) => {
  values.sort((a, b) => preference(a.path) - preference(b.path) || a.path.localeCompare(b.path));
  const canonical = values[0];
  const projections = values.slice(1).map(value => ({ kind: 'mirror', path: value.path, digest: value.digest, generated: value.path.includes('/plugins/') || value.path.includes('/contracts/') }));
  return {
    logicalName: logicalName(canonical.path),
    id,
    version: versionFor(canonical.path, canonical.schema),
    format: 'json-schema',
    dialect: canonical.schema.$schema,
    lifecycle: 'active',
    stability: 'stable',
    owner: { id: ownerFor(canonical.path) },
    authority: { kind: 'canonical', path: canonical.path },
    compatibility: { mode: 'unknown' },
    consumers: [],
    ...authorizationMetadata(canonical.path),
    ...(projections.length ? { projections } : {}),
  };
}).sort((a, b) => a.id.localeCompare(b.id));

const manifest = {
  $schema: '../domain-manifest.v1.schema.json',
  schemaVersion: '1',
  domain: 'repository-json-schemas',
  owner: { id: 'aiwg-maintainers' },
  policy: { strict: true, remoteReferences: 'locked', compatibility: 'unknown' },
  artifacts,
};

const rendered = `${JSON.stringify(manifest, null, 2)}\n`;
if (checkOnly) {
  if (readFileSync(output, 'utf8') !== rendered) {
    console.error(`${repositoryPath(output)} is stale; run npm run schema:catalog.`);
    process.exitCode = 1;
  } else console.log(`${repositoryPath(output)} is current (${artifacts.length} authorities, ${records.length} files).`);
} else {
  writeFileSync(output, rendered);
  console.log(`Wrote ${repositoryPath(output)} with ${artifacts.length} authorities from ${records.length} schema files.`);
}
