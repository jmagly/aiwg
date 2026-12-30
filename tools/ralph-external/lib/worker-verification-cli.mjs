// Expose the installed trusted verifier through the existing worker-run CLI.
import { prepareDeliveryRecord, lookupDeliveryRecord } from './worker-delivery-record.mjs';
import { deliverTypedStop } from './typed-stop-delivery.mjs';
import { createHash } from 'node:crypto';
import { closeSync, lstatSync, mkdtempSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, relative, sep, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { importImpl } from '../../_resolve-impl.mjs';
import { boundedPrivateRead, invocationRecordLimit } from './worker-inputs.mjs';
import { verifyRetryPredecessor } from '../session-launcher.mjs';
import { pinArtifact, resolveWorktreeRoot, verifyWorkerArtifact } from './trusted-verification.mjs';
import { missingRequiredCapabilities, probeVerificationIsolationCapabilities } from './verification-isolation.mjs';
import { WorkerDeliveryRefusal, requireWorkerScope, requireDeliveryArtifact, readDeliveryExit, prepareWorkerDeliveryGuard } from './worker-delivery-guards.mjs';

const usage = 'Usage: ralph-external --verify-worker --run-dir ABS_DIR --check JSON [--check JSON] [--artifact ABS_FILE] [--deliverable ABS_FILE] [--check-descendants] [--json] (lookup: --verify-worker --delivery-status --deliverable ABS_FILE --json)';
const checkKeys = new Set(['id', 'command', 'args', 'cwd', 'envNames', 'timeoutMs']);
const absolute = value => typeof value === 'string' && isAbsolute(value) && !value.includes('\0');

export function parseWorkerVerificationArgs(args) {
  const result = { checks: [], json: false };
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag !== '--check' && seen.has(flag)) throw new Error(`Duplicate verification option: ${flag}`);
    seen.add(flag);
    if (flag === '--verify-worker') continue;
    if (flag === '--check-descendants') { result.checkDescendants = true; continue; }
    if (flag === '--delivery-status') { result.deliveryStatus = true; continue; }
    if (flag === '--accept-scope-violations') { result.acceptScopeViolations = true; continue; }
    if (flag === '--json') { result.json = true; continue; }
    if (!['--run-dir', '--artifact', '--deliverable', '--check'].includes(flag)) throw new Error(`Unsupported verification option: ${flag}`);
    const value = args[++i];
    if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value`);
    if (flag !== '--check') {
      if (!absolute(value)) throw new Error(`${flag} requires an absolute NUL-free path`);
      result[flag === '--run-dir' ? 'runDir' : flag === '--artifact' ? 'artifactPath' : 'deliverablePath'] = value;
      continue;
    }
    if (Buffer.byteLength(value) > 65536 || result.checks.length >= 32) throw new Error('Protected check input exceeds bounds');
    const check = JSON.parse(value);
    if (!check || Array.isArray(check) || typeof check !== 'object' || Object.keys(check).some(key => !checkKeys.has(key))
      || typeof check.id !== 'string' || !check.id || result.checks.some(entry => entry.id === check.id)
      || !absolute(check.command) || check.args !== undefined && (!Array.isArray(check.args) || check.args.some(arg => typeof arg !== 'string' || arg.includes('\0')))
      || check.cwd !== undefined && !absolute(check.cwd)
      || check.envNames !== undefined && (!Array.isArray(check.envNames) || check.envNames.some(name => typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)))
      || check.timeoutMs !== undefined && (!Number.isSafeInteger(check.timeoutMs) || check.timeoutMs <= 0 || check.timeoutMs > 86400000)) {
      throw new Error('Invalid protected check: require a unique id, absolute command, and optional args/cwd/envNames/timeoutMs; isolation overrides are forbidden');
    }
    result.checks.push(check);
  }
  if (!seen.has('--verify-worker') || (result.deliveryStatus ? !result.deliverablePath || result.runDir || result.checks.length || result.artifactPath || result.checkDescendants : !result.runDir || !result.checks.length)) throw new Error(usage);
  return result;
}

// Publish only bytes matching this verifier call's acceptance; logs are never authority.
export function deliverVerifiedArtifact(result, { artifactPath, deliverablePath, worktreeRoot, writableRoots = [] }) {
  if (result.status !== 'accepted' || !deliverablePath) return;
  const root = resolveWorktreeRoot(worktreeRoot);
  const parent = realpathSync(dirname(deliverablePath));
  const destination = join(parent, basename(deliverablePath));
  for (const tree of [root, ...writableRoots]) {
    const rel = relative(realpathSync(tree), destination);
    if (rel === '' || rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)) {
      throw new Error('--deliverable must be outside worker-writable roots');
    }
  }
  let existing;
  try { existing = lstatSync(destination); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (existing && (!existing.isFile() || existing.nlink !== 1)) throw new Error('--deliverable must be a regular non-linked file or an absent path');
  const pinned = pinArtifact(root, artifactPath);
  let bytes;
  try {
    // Bounded by pinArtifact's size limit, plus one byte to detect growth.
    const buffer = Buffer.alloc(pinned.stat.size + 1);
    let offset = 0, count;
    while (offset < buffer.length && (count = readSync(pinned.fd, buffer, offset, buffer.length - offset, offset)) > 0) offset += count;
    bytes = buffer.subarray(0, offset);
    if (`sha256:${createHash('sha256').update(bytes).digest('hex')}` !== result.artifactDigest) {
      throw new Error('artifact digest changed after acceptance; refusing --deliverable');
    }
  } finally { closeSync(pinned.fd); }
  const staging = mkdtempSync(join(parent, '.aiwg-deliver-'));
  try {
    const staged = join(staging, 'artifact');
    writeFileSync(staged, bytes, { flag: 'wx', mode: 0o600 });
    renameSync(staged, destination);
  } finally { rmSync(staging, { recursive: true, force: true }); }
}

export async function verifyWorkerRun(request, dependencies = {}) {
  if (Object.hasOwn(request, 'typedStop')) return deliverTypedStop(request, { ...dependencies, prepareRecord: dependencies.prepareRecord ?? prepareDeliveryRecord });
  try { return await verifyWorkerRunRequest(request, dependencies); }
  catch (error) {
    if (!(error instanceof WorkerDeliveryRefusal)) throw error;
    return { status: 'rejected', verifierId: 'trusted-verification@1', runnerRef: new URL('./trusted-verification.mjs', import.meta.url).href,
      artifactDigest: null, evidence: [], findings: [error.message], errorCode: error.code, ...error.scopeVerdict,
      controlledContext: 'publication request refused before protected checks', isolation: { mode: 'n/a', degraded: [] } };
  }
}

async function verifyWorkerRunRequest({ runDir, checks, artifactPath, deliverablePath, checkDescendants = false, acceptScopeViolations = false, projectDir = process.cwd() }, { prepareRecord = prepareDeliveryRecord } = {}) {
  const { inspectWorkerPath: inspect } = await importImpl(import.meta.url, 'serve/worker-invocation-paths.js');
  const record = JSON.parse((await boundedPrivateRead(join(runDir, 'invocation.json'), invocationRecordLimit, inspect, true, true)).toString('utf8'));
  const worktreeRoot = record.worktree?.path;
  if (deliverablePath) requireDeliveryArtifact(artifactPath, record.paths?.final);
  artifactPath ??= record.paths?.final;
  if (!absolute(worktreeRoot) || !absolute(artifactPath)) throw new Error('Launcher record requires absolute worktree and artifact paths');
  // Independently loaded installed qualifications own writable roots; the record
  // being authenticated cannot declare the only roots used to authenticate it.
  const { loadWorkerInputs } = await importImpl(import.meta.url, 'cli/handlers/models.js');
  const inputs = await loadWorkerInputs({ cwd: projectDir, args: [], rawArgs: [],
    frameworkRoot: fileURLToPath(new URL('../../../', import.meta.url)) });
  const writableRoots = Object.values(inputs.drivers).flatMap(driver => driver.qualification.installation?.workerWritableRoots ?? []);
  if (!writableRoots.length) throw new Error('Trusted worker installation writable roots are required; run verification from the configured conductor project');
  // Reuse the launcher's owned-record and confirmed-stop checks. Never run checks
  // concurrently with a worker, or read check definitions out of worker metadata.
  const exit = deliverablePath ? await readDeliveryExit(runDir, inspect) : null;
  const settled = await verifyRetryPredecessor({ runDir, invocationId: record.invocationId }, { inspect, workerWritableRoots: [worktreeRoot, ...writableRoots], checkDescendants });
  const scopeVerdict = await requireWorkerScope(record, acceptScopeViolations, settled);
  const guardArtifact = deliverablePath ? await prepareWorkerDeliveryGuard({ worktreeRoot, artifactPath, finalPath: record.paths?.final, checks, exit, inspect }) : undefined;
  const capabilities = probeVerificationIsolationCapabilities();
  const missing = missingRequiredCapabilities(capabilities);
  const runnerRef = new URL('./trusted-verification.mjs', import.meta.url).href;
  if (!capabilities.backend || missing.length) {
    return { status: 'blocked', verifierId: 'trusted-verification@1', runnerRef, artifactDigest: null, evidence: [],
      findings: [`ISOLATION_UNAVAILABLE: required verification isolation is unavailable (${missing.join(', ')}); ${capabilities.reason}`],
      controlledContext: 'protected checks refused before execution', isolation: { mode: capabilities.mode, backend: capabilities.backend, degraded: capabilities.degraded, evidence: capabilities.evidence, rejectedBackends: capabilities.rejectedBackends }, errorCode: 'ISOLATION_UNAVAILABLE' };
  }
  // CLI arguments are conductor-owned protected definitions. Register exactly
  // their binaries, never a manifest, PATH search, directory or worker claim.
  const result = verifyWorkerArtifact({ worktreeRoot, artifactPath, checks, guardArtifact,
    allowedCheckBinaries: checks.map(check => check.command), runnerRef });
  if (result.status === 'accepted' && deliverablePath) {
    const complete = await prepareRecord(projectDir, { artifactDigest: result.artifactDigest, deliverablePath,
      verifierId: result.verifierId, runDir, invocationId: record.invocationId });
    deliverVerifiedArtifact(result, { artifactPath, deliverablePath, worktreeRoot, writableRoots });
    result.deliveryRecord = await complete();
  }
  return Object.assign(result, scopeVerdict);
}

export async function runWorkerVerificationCli(args, { stdout = console.log, stderr = console.error } = {}) {
  let result;
  try {
    const request = parseWorkerVerificationArgs(args);
    if (request.deliveryStatus) {
      const delivery = await lookupDeliveryRecord(process.cwd(), request.deliverablePath);
      stdout(args.includes('--json') ? JSON.stringify(delivery) : `Deliverable: ${delivery.verified ? 'verified' : 'unverified'}`);
      return delivery.verified ? 0 : 1;
    }
    result = await verifyWorkerRun(request);
  } catch (error) {
    result = { status: 'rejected', verifierId: 'trusted-verification@1', runnerRef: new URL('./trusted-verification.mjs', import.meta.url).href,
      artifactDigest: null, evidence: [], findings: [error.message], errorCode: 'VERIFICATION_REQUEST_FAILED',
      controlledContext: 'verification request refused', isolation: { mode: 'n/a', degraded: [] } };
  }
  const exitCode = result.status === 'accepted' ? 0 : result.status === 'blocked' ? 2 : 1;
  const output = { version: 1, kind: 'worker-verification', ...result, exitCode };
  if (args.includes('--json')) stdout(JSON.stringify(output));
  else {
    stdout(`Worker verification: ${result.status}`);
    for (const finding of result.findings) stdout(finding);
  }
  if (exitCode) stderr(`Worker verification ${result.status}: ${result.errorCode ?? result.findings.join('; ')}`);
  return exitCode;
}
