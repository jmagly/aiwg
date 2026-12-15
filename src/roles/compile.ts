// Compile the canonical role metalanguages into existing authorization surfaces.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import { parseDocument } from 'yaml';
import { findPackageRoot } from '../cli/find-package-root.js';
import { payloadDigest } from '../effects/identity.js';
import type { WorkerExecution } from '../config/worker-parallelism.js';
import type { HitlProfile } from '../policy/hitl-types.js';

export type BlastRadius = 'low' | 'medium' | 'high' | 'critical';
export const blastRadii: BlastRadius[] = ['low', 'medium', 'high', 'critical'];
export interface AccessRole {
  apiVersion: 'ops.aiwg.io/v1' | 'workflow.aiwg.io/v1';
  kind: 'OpsRole' | 'WorkflowRole';
  metadata: { name: string; namespace?: string; labels?: Record<string, string> };
  spec: {
    description: string; tools: { allow?: string[]; deny?: string[] };
    blast_radius_ceiling: BlastRadius; gates: { required_for?: BlastRadius[] };
    audit: { level: 'minimal' | 'standard' | 'verbose' };
    restrictions?: { read_only?: boolean; no_mutations?: boolean; allowed_paths?: string[] };
  };
}
export interface CompiledAccessRole {
  name: string;
  digest: string;
  permissions: WorkerExecution;
  blastRadiusCeiling: BlastRadius;
  gates: BlastRadius[];
  hitlCategories: HitlProfile['categories'];
  auditLevel: 'minimal' | 'standard' | 'verbose';
}
const validators = new Map<string, ReturnType<Ajv['compile']>>();
function validator(kind: string) {
  if (validators.has(kind)) return validators.get(kind)!;
  const root = findPackageRoot(dirname(fileURLToPath(import.meta.url)));
  if (!root) throw new Error('Role schema package unavailable');
  const relative = kind === 'WorkflowRole'
    ? 'agentic/code/addons/aiwg-utils/workflow/schemas/workflow-role.schema.json'
    : 'agentic/code/frameworks/ops-complete/schemas/metalanguage/ops-role.schema.json';
  let bytes: string;
  try { bytes = readFileSync(join(root, relative), 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    bytes = readFileSync(join(root, 'schemas/policy', kind + '.v1.schema.json'), 'utf8');
  }
  const validate = new Ajv({ strict: true, allErrors: true }).compile(JSON.parse(bytes));
  validators.set(kind, validate);
  return validate;
}
export function parseAccessRole(yaml: string): AccessRole {
  if (!yaml || Buffer.byteLength(yaml) > 65536) throw new Error('Invalid bounded role YAML');
  const document = parseDocument(yaml, { uniqueKeys: true });
  if (document.errors.length) throw new Error('Invalid role YAML');
  const role = document.toJS({ maxAliasCount: 0 }) as AccessRole;
  if (!role || !['OpsRole', 'WorkflowRole'].includes(role.kind) || !validator(role.kind)(role)
    || !/^[a-z][a-z0-9-]{0,62}$/.test(role.metadata.name)) throw new Error('Invalid access role schema or name');
  for (const tool of [...role.spec.tools.allow ?? [], ...role.spec.tools.deny ?? []]) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(tool)) throw new Error(`Role '${role.metadata.name}': invalid tool name`);
  }
  for (const prefix of role.spec.restrictions?.allowed_paths ?? []) {
    if (!prefix || prefix.startsWith('/') || /[\\\0*?\[\]{}]/.test(prefix)
      || prefix.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new Error(`Role '${role.metadata.name}': allowed_paths must be relative path prefixes`);
    }
    // Delegations list role digests beside paths, so a path in that form would also delegate another role.
    if (prefix.startsWith('role:')) {
      throw new Error(`Role '${role.metadata.name}': allowed_paths cannot start with 'role:', which names a role`);
    }
  }
  return role;
}
export function compileAccessRole(yaml: string): CompiledAccessRole {
  const role = parseAccessRole(yaml);
  const { spec } = role;
  const readOnly = spec.restrictions?.read_only || spec.restrictions?.no_mutations;
  const deny = [...new Set([...spec.tools.deny ?? [], ...(readOnly ? ['Write', 'Edit', 'MultiEdit', 'Bash'] : [])])];
  const allow = [...new Set(spec.tools.allow ?? [])].filter(tool => !deny.includes(tool));
  const categories: HitlProfile['categories'] = [];
  if (allow.some(tool => ['Read', 'Grep', 'Glob'].includes(tool))) categories.push('repo.read');
  if (allow.some(tool => ['Write', 'Edit', 'MultiEdit'].includes(tool))) categories.push('repo.edit', 'docs.edit');
  if (allow.includes('Bash')) categories.push('test.run', 'testnet.configure');
  return { name: role.metadata.name, digest: payloadDigest(yaml),
    permissions: { sandbox: readOnly ? 'read-only' : 'workspace-write', approval: 'never',
      allowTools: allow, denyTools: deny,
      allowedPaths: spec.restrictions?.allowed_paths?.flatMap(prefix => [prefix, `${prefix}/**`]) ?? ['**'] },
    hitlCategories: categories, blastRadiusCeiling: spec.blast_radius_ceiling,
    gates: [...spec.gates.required_for ?? []], auditLevel: spec.audit.level };
}
