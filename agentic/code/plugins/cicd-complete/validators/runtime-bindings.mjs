// Reviewed runtime boundary, using the existing OpsCapability registry and predicates.
// No shell interpolation, forge access, workflow dispatch or implicit implementation.
import { readFileSync, realpathSync, statSync, mkdtempSync, writeFileSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, sep, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { load } from 'js-yaml';

export const bindingDigest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
function localFile(workspace, file) {
  if (typeof file !== 'string' || !file) throw new Error('local evidence path required');
  const root = realpathSync(workspace);
  const target = realpathSync(resolve(root, file));
  if (!target.startsWith(root + sep) || !statSync(target).isFile()) throw new Error(`outside workspace or not a file: ${file}`);
  return target;
}
function evidenceDirectory(workspace, file) {
  const root = realpathSync(workspace);
  const parent = dirname(resolve(root, file));
  let existing = parent;
  while (!existsSync(existing)) existing = dirname(existing);
  const real = realpathSync(existing);
  if (real !== root && !real.startsWith(root + sep)) throw new Error('evidence destination outside workspace');
  mkdirSync(parent, { recursive: true });
  return parent;
}
const typeMatches = (type, value) => ({ string: () => typeof value === 'string' && value.length > 0,
  path: () => typeof value === 'string' && value.length > 0, integer: () => Number.isInteger(value),
  number: () => typeof value === 'number' && Number.isFinite(value), boolean: () => typeof value === 'boolean',
  list: () => Array.isArray(value), object: () => value !== null && typeof value === 'object' && !Array.isArray(value),
}[type]?.() ?? false);
export function capabilityPredicate(resource) {
  // Only this bounded literal jq form is supported by the reference. Other
  // capabilities need a separately reviewed adapter, never shell substitution.
  const match = /^jq -e '([\s\S]+)' '\{\{ evidence_path \}\}'$/.exec(resource.spec.verification?.command ?? '');
  if (!match || resource.spec.verification.expect !== 'true') throw new Error('unsupported verification implementation');
  return match[1];
}

export function preflightRuntimeBindings(bindings, registry, { workspace, validateBindings, runtime = true } = {}) {
  const diagnostics = [];
  const add = (path, message) => diagnostics.push({ path, message });
  if (!validateBindings || !validateBindings(bindings)) {
    return { valid: false, diagnostics: [{ path: '/bindings', message: `CIRuntimeBindings schema: ${JSON.stringify(validateBindings?.errors ?? 'validator required')}` }] };
  }
  if (runtime && bindings.fixture_only === true) add('/fixture_only', 'fixture preview cannot authorize runtime');
  if (runtime) {
    if (!bindings.adapter) add('/adapter', 'missing reviewed runtime entry point');
    else {
      if (bindings.capability_command !== `node ${bindings.adapter.path}`) add('/capability_command', 'must invoke the reviewed Node adapter entry point');
      try {
        const file = localFile(workspace, bindings.adapter.path);
        if (bindingDigest(readFileSync(file)) !== bindings.adapter.digest) add('/adapter/digest', 'runtime adapter digest mismatch');
      } catch (error) { add('/adapter/path', error.message); }
    }
  }
  if (!bindings.capabilities) add('/capabilities', 'reviewed capability implementations required');
  if (registry.registrationErrors?.length) add('/registry', 'capability registry has registration errors');
  for (const [id, binding] of Object.entries(bindings.capabilities ?? {})) {
    const path = `/capabilities/${id}`;
    const file = registry.capabilities.get(binding.capability);
    if (!file) { add(path, `missing OpsCapability ${binding.capability}`); continue; }
    const bytes = readFileSync(file);
    const resource = load(bytes.toString());
    if (resource.spec.version !== binding.version) add(`${path}/version`, 'installed capability version mismatch');
    for (const input of resource.spec.inputs ?? []) {
      const value = binding.inputs[input.name];
      if (value === undefined ? input.required : !typeMatches(input.type, value)) add(`${path}/inputs/${input.name}`, `required/type mismatch (${input.type})`);
      if (value !== undefined && input.enum && !input.enum.includes(value)) add(`${path}/inputs/${input.name}`, 'value outside capability enum');
    }
    try { capabilityPredicate(resource); } catch (error) { add(`${path}/verification`, error.message); }
    if (!runtime) continue;
    if (!/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(binding.inputs.revision ?? '')) add(`${path}/inputs/revision`, 'runtime requires resolved immutable revision');
    const implementation = binding.implementation;
    if (!implementation) { add(`${path}/implementation`, 'missing reviewed implementation'); continue; }
    if (implementation.definition_digest !== bindingDigest(bytes)) add(`${path}/implementation/definition_digest`, 'capability definition digest mismatch');
    try {
      const target = localFile(workspace, implementation.path);
      if (bindingDigest(readFileSync(target)) !== implementation.digest) add(`${path}/implementation/digest`, 'implementation digest mismatch');
    } catch (error) { add(`${path}/implementation/path`, error.message); }
  }
  return { valid: diagnostics.length === 0, diagnostics };
}

// One explicitly selected invocation, never an orchestrator. Retry is refused:
// diagnostic repetitions must retain the first result outside this boundary.
// A reviewed Node implementation receives an input file and a fresh evidence file.
export function runBoundCapability(bindings, id, registry, { workspace, validateBindings,
  inputs, capability, priorExitCode = 0, retry = { max_attempts: 1 }, timeout = 10000 } = {}) {
  const failure = (message, exitCode = 1) => ({ exitCode: priorExitCode || exitCode, diagnostics: [message] });
  if (!Number.isInteger(priorExitCode) || priorExitCode < 0 || priorExitCode > 255) throw new Error('invalid prior status');
  if (retry.max_attempts !== 1) return failure('retry unsupported: preserve first failure; review a diagnostic retry adapter');
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 60000) return failure('timeout must be 1..60000 ms');
  const preflight = preflightRuntimeBindings(bindings, registry, { workspace, validateBindings });
  if (!preflight.valid) return failure(JSON.stringify(preflight.diagnostics));
  const binding = bindings.capabilities[id];
  if (!binding || binding.capability !== capability || !equal(inputs, binding.inputs)) return failure('invocation differs from reviewed binding');
  const resource = load(readFileSync(registry.capabilities.get(binding.capability), 'utf8'));
  const temporary = mkdtempSync(join(tmpdir(), 'ci-capability-'));
  try {
    const inputFile = join(temporary, 'inputs.json'); const evidenceFile = join(temporary, 'evidence.json');
    const home = join(temporary, 'home'); mkdirSync(home);
    writeFileSync(inputFile, JSON.stringify(inputs));
    const implementation = localFile(workspace, binding.implementation.path);
    // Discard child output: reviewed adapters retain sanitized evidence, not env or credentials.
    const child = spawnSync(process.execPath, [implementation, inputFile, evidenceFile], { cwd: workspace,
      env: { PATH: process.env.PATH, HOME: home, TMPDIR: temporary }, timeout, maxBuffer: 65536, stdio: 'ignore' });
    const original = child.status ?? 1;
    if (original !== 0) return failure('implementation failed; original status retained', original);
    if (!existsSync(evidenceFile)) return failure('missing evidence');
    const bytes = readFileSync(localFile(temporary, 'evidence.json'));
    if (bytes.length > 1024 * 1024) return failure('evidence exceeds 1 MiB');
    const evidence = JSON.parse(bytes);
    if (!equal(evidence.inputs, inputs)) return failure('evidence input snapshot mismatch');
    if (inputs.revision !== undefined && evidence.revision !== inputs.revision) return failure('evidence revision mismatch');
    // Reports/artifacts listed by the reviewed implementation must exist and match
    // actual bytes. A predicate that requires a report still rejects an empty list.
    const reports = [...(evidence.files ?? []), ...(evidence.reports ?? [])];
    for (const [pathKey, digestKey] of [['report_path', 'report_digest'], ['test_report', 'test_report_digest']]) {
      if (evidence[pathKey] !== undefined || evidence[digestKey] !== undefined) reports.push({ path: evidence[pathKey], digest: evidence[digestKey] });
    }
    for (const blob of reports) {
      if (bindingDigest(readFileSync(localFile(workspace, blob.path))) !== blob.digest) return failure('evidence file digest mismatch');
    }
    const verified = spawnSync('jq', ['-e', capabilityPredicate(resource), evidenceFile], {
      encoding: 'utf8', timeout, maxBuffer: 65536, env: { PATH: process.env.PATH, HOME: home } });
    if (verified.status !== 0 || verified.stdout.trim() !== 'true') return failure('capability verification failed');
    const destination = resolve(workspace, binding.evidence_path);
    evidenceDirectory(workspace, binding.evidence_path);
    // Resolve the parent too: schema validation alone cannot detect symlink escapes.
    const parent = realpathSync(dirname(destination)); const root = realpathSync(workspace);
    if (parent !== root && !parent.startsWith(root + sep)) return failure('evidence destination outside workspace');
    if (existsSync(destination)) return failure('evidence destination already exists; immutable receipt required');
    writeFileSync(destination, bytes, { flag: 'wx' });
    return { exitCode: priorExitCode, diagnostics: [], evidence: { path: binding.evidence_path, digest: bindingDigest(bytes) },
      verification: 'installed OpsCapability jq predicate', originalExitCode: original };
  } catch (error) { return failure(error.message); }
  finally { rmSync(temporary, { recursive: true, force: true }); }
}
