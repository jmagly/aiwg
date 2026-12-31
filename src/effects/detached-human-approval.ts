/** Detached host approval. Trust and replay storage are never selected by a project or its environment. */
import { execFileSync } from 'node:child_process';
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { canonicalJson, isRecord } from '../security/artifact-trust.js';
import { integrityError } from './errors.js';
import { assertSigningBoundary, assertSigningPlatform } from './host-registry/environment.mjs';
import { assertAccount, checkedAncestors, checkedFile, fsyncDirectory, missing } from './host-registry/files.mjs';
import { directoryIdentity } from './host-registry/identity.mjs';
import { parseProtectedJson } from './host-registry/json.mjs';
import { withSourceStateLock } from './source-state-lock.js';
import { replaceFile } from './store.js';

export type ApprovalPurpose = 'effect.keys.adopt' | 'effect.decision.record';
export interface HumanApprovalPlan<T> {
  schema: 'aiwg.detached-human-approval.v1';
  purpose: ApprovalPurpose;
  host: string;
  hostId: string;
  account: number;
  project: string;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
  approverKeyId: string;
  details: T;
}

/** Only injected by in-process tests. The test directory stands in for the protected host root. */
export interface ApprovalTestHost { root: string }
const refused = (reason: string) => integrityError(reason, 'Detached human approval refused: ' + reason);
const lifetime = 15 * 60_000;
const hex256 = /^[0-9a-f]{64}$/;

export function canonicalApprovalBytes(value: unknown): Buffer {
  // The common encoder rejects non-finite numbers and non-JSON primitives. Also
  // exclude exotic objects, hidden members, getters, sparse arrays and cycles.
  const seen = new Set<object>();
  function check(item: unknown): void {
    if (!item || typeof item !== 'object') return;
    const array = Array.isArray(item);
    const keys = Object.keys(item);
    if (seen.has(item) || Reflect.ownKeys(item).length !== keys.length + Number(array)
      || (array ? keys.some((key, i) => key !== String(i)) || keys.length !== item.length
        : ![Object.prototype, null].includes(Object.getPrototypeOf(item)))) throw refused('non-json');
    seen.add(item);
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(item, key)!;
      if (!('value' in descriptor)) throw refused('non-json');
      check(descriptor.value);
    }
    seen.delete(item);
  }
  check(value);
  return Buffer.from(canonicalJson(value), 'utf8');
}

export function assertDetachedHost(env = process.env): void {
  assertSigningBoundary();
  assertSigningBoundary(env);
  assertSigningPlatform();
  for (const source of [process.env, env]) {
    if (Object.keys(source).some(key => /^AIWG_(?:CONFINED|WORKER_|RALPH_WORKER)/.test(key))) throw refused('worker-refused');
  }
}

const trustDirectory = (test?: ApprovalTestHost) => test?.root ?? '/etc/aiwg';

/** Linux flock belongs to the open file description. Keep our copy open through
 * rename. Administrative replacements take the exclusive lock on this directory. */
export function withApprovalAuthority(test: ApprovalTestHost | undefined, commit: () => void): void {
  const fd = openSync(trustDirectory(test), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    try {
      execFileSync('/usr/bin/flock', ['--shared', '--nonblock', '3'], {
        stdio: ['ignore', 'ignore', 'ignore', fd], env: {}, cwd: '/',
      });
    } catch { throw refused('approval-authority-lock'); }
    commit();
  } finally { closeSync(fd); }
}

function trustedApprover(purpose: ApprovalPurpose, keyId?: string, test?: ApprovalTestHost) {
  assertDetachedHost();
  const file = join(trustDirectory(test), 'human-approvers.json');
  const uid = test ? assertAccount().account.uid : 0;
  try {
    const root = lstatSync('/');
    if (!test && (root.uid !== 0 || root.mode & 0o022)) throw refused('trust-directory');
    const recheck = test ? undefined : checkedAncestors(dirname(file), 0);
    const parent = lstatSync(dirname(file));
    if (!parent.isDirectory() || parent.uid !== uid || parent.mode & 0o022) throw refused('trust-directory');
    const fd = openSync(file, constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_RDONLY);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.uid !== uid || stat.mode & 0o022 || stat.nlink !== 1 || stat.size > 1024 ** 2) throw refused('trust-file');
      const trust = parseProtectedJson(readFileSync(fd));
      recheck?.();
      if (trust.schema !== 'aiwg.human-approvers.v1' || typeof trust.hostId !== 'string'
        || !hex256.test(trust.hostId) || !Array.isArray(trust.approvers)) throw refused('trust-schema');
      const hostId: string = trust.hostId;
      const ids = new Set<string>();
      const candidates = [];
      for (const entry of trust.approvers) {
        if (typeof entry.publicKeyPem !== 'string' || !entry.publicKeyPem.startsWith('-----BEGIN PUBLIC KEY-----')
          || !Array.isArray(entry.purposes) || typeof entry.revoked !== 'boolean') throw refused('trust-entry');
        const key = createPublicKey(entry.publicKeyPem);
        const id = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
        if (key.asymmetricKeyType !== 'ed25519' || id !== entry.keyId || ids.has(id)) throw refused('trust-key');
        ids.add(id);
        if (!entry.revoked && entry.purposes.includes(purpose) && (keyId === undefined || keyId === id)) candidates.push({ key, id, hostId });
      }
      if (candidates.length === 1) return candidates[0];
    } finally { closeSync(fd); }
  } catch { throw refused('unsafe-human-trust'); }
  throw refused('human-approver-unavailable');
}

export function createHumanApproval<T>(purpose: ApprovalPurpose, project: string, details: T, now: number,
  keyId?: string, test?: ApprovalTestHost): HumanApprovalPlan<T> {
  const { id, hostId } = trustedApprover(purpose, keyId, test);
  return { schema: 'aiwg.detached-human-approval.v1', purpose, host: hostname(), hostId, account: assertAccount().account.uid,
    project, nonce: randomBytes(32).toString('hex'), issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + lifetime).toISOString(), approverKeyId: id, details };
}

function checkPlanShape(plan: HumanApprovalPlan<unknown>): void {
  if (!isRecord(plan) || !Object.hasOwn(plan, 'details') || !isRecord(plan.details) || typeof plan.issuedAt !== 'string'
    || typeof plan.expiresAt !== 'string') throw refused('approval-binding');
}

/** Also sampled immediately before publication, after signature verification. */
export function assertApprovalWindow(plan: HumanApprovalPlan<unknown>, at: number): void {
  checkPlanShape(plan);
  const issued = Date.parse(plan.issuedAt), expires = Date.parse(plan.expiresAt);
  if (!Number.isFinite(at) || !(issued <= at && at < expires && expires - issued <= lifetime)
    || new Date(issued).toISOString() !== plan.issuedAt || new Date(expires).toISOString() !== plan.expiresAt) throw refused('approval-binding');
}

export function verifyHumanApproval(plan: HumanApprovalPlan<unknown>, signature: string, purpose: ApprovalPurpose,
  project: string, at: number, test?: ApprovalTestHost): void {
  assertApprovalWindow(plan, at);
  if (plan.schema !== 'aiwg.detached-human-approval.v1' || Object.keys(plan).length !== 11
    || plan.purpose !== purpose || plan.project !== project || plan.host !== hostname() || plan.account !== assertAccount().account.uid
    || typeof plan.nonce !== 'string' || !hex256.test(plan.nonce) || typeof plan.approverKeyId !== 'string'
    || typeof signature !== 'string') throw refused('approval-binding');
  const { key, hostId } = trustedApprover(purpose, plan.approverKeyId, test);
  if (plan.hostId !== hostId) throw refused('approval-binding');
  const raw = Buffer.from(signature.trim(), 'base64');
  if (raw.length !== 64 || raw.toString('base64') !== signature.trim()
    || !verify(null, canonicalApprovalBytes(plan), key, raw)) throw refused('approval-signature');
}

function stateDirectory(project: string, test?: ApprovalTestHost, create = false) {
  assertDetachedHost();
  const { uid, homedir } = assertAccount().account;
  const home = test?.root ?? homedir;
  const base = join(home, '.config/aiwg');
  const state = join(base, 'human-approval-state');
  if (state === project || state.startsWith(project + '/') || project.startsWith(state + '/') || project === '/') throw refused('state-in-project');
  if (!test) checkedAncestors(home, uid);
  for (const path of [home, dirname(base), base, state]) {
    if (create && path !== home) {
      try { mkdirSync(path, { mode: 0o700 }); fsyncDirectory(dirname(path)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.uid !== uid || stat.mode & 0o022
      || path === state && (stat.mode & 0o7777) !== 0o700) throw refused('unsafe-approval-state');
  }
  if (!test) directoryIdentity(state);
  return state;
}

export interface ApprovalReceipt<T, R> {
  plan: HumanApprovalPlan<T>;
  signature: string;
  at: string;
  result: R;
  complete: boolean;
}

export function approvalReceipt<T, R>(project: string, nonce: string, test?: ApprovalTestHost): ApprovalReceipt<T, R> | undefined {
  if (typeof nonce !== 'string' || !hex256.test(nonce)) throw refused('approval-nonce');
  const limit = 4 * 1024 ** 2;
  let bytes: Buffer;
  try {
    const path = join(stateDirectory(project, test), nonce + '.json');
    bytes = checkedFile(path, assertAccount().account.uid, limit, true);
  } catch (error) { if (missing(error)) return undefined; throw error; }
  const receipt: ApprovalReceipt<T, R> = parseProtectedJson(bytes, limit);
  if (!isRecord(receipt) || Object.keys(receipt).length !== 5 || !isRecord(receipt.plan)
    || receipt.plan.nonce !== nonce || typeof receipt.signature !== 'string' || typeof receipt.complete !== 'boolean'
    || typeof receipt.at !== 'string' || !Number.isFinite(Date.parse(receipt.at))
    || new Date(receipt.at).toISOString() !== receipt.at || !Object.hasOwn(receipt, 'result')) throw refused('approval-receipt');
  return receipt;
}

/** Serialize all destinations. Persist the exact prepared result before publication.
 * Only the same request may finish an interrupted publication, without signing again. */
export async function consumeHumanApproval<T, R>(options: {
  plan: HumanApprovalPlan<T>; signature: string; purpose: ApprovalPurpose; project: string;
  now: () => number; test?: ApprovalTestHost;
  prepare: (at: string) => Promise<R>;
  /** Read-only evidence check. May finalize a pending receipt even after expiry. */
  alreadyPublished?: (receipt: ApprovalReceipt<T, R>) => Promise<boolean>;
  publish: (receipt: ApprovalReceipt<T, R>, recovering: boolean) => Promise<void>;
}): Promise<R> {
  const { plan, purpose, project, now, test } = options;
  const signature = options.signature.trim();
  const check = () => verifyHumanApproval(plan, signature, purpose, project, now(), test);
  // Authenticate before touching replay state. Expiry is enforced under the
  // lock before any new preparation or publication, including retries.
  checkPlanShape(plan);
  const initial = now();
  const expiredRetry = options.alreadyPublished && initial >= Date.parse(plan.expiresAt);
  verifyHumanApproval(plan, signature, purpose, project, expiredRetry ? Date.parse(plan.issuedAt) : initial, test);
  const dir = stateDirectory(project, test, true);
  return withSourceStateLock(join(dir, 'approval.lock'), AbortSignal.timeout(30_000), async () => {
    const prior = approvalReceipt<T, R>(project, plan.nonce, test);
    if (prior !== undefined && (prior.complete !== false || prior.signature !== signature
      || !canonicalApprovalBytes(prior.plan).equals(canonicalApprovalBytes(plan)))) throw refused('approval-replay');
    const path = join(dir, plan.nonce + '.json');
    const save = (receipt: ApprovalReceipt<T, R>) => {
      stateDirectory(project, test);
      const bytes = canonicalApprovalBytes(receipt);
      if (bytes.length > 4 * 1024 ** 2) throw refused('approval-size');
      return replaceFile(dir, path, bytes.toString());
    };
    if (prior !== undefined && options.alreadyPublished) {
      verifyHumanApproval(plan, signature, purpose, project, Date.parse(prior.at), test);
      if (await options.alreadyPublished(prior)) {
        await save({ ...prior, complete: true });
        return prior.result;
      }
    }
    check();
    const at = new Date(now()).toISOString();
    const receipt = prior ?? { plan, signature, at, result: await options.prepare(at), complete: false };
    check();
    if (prior === undefined) await save(receipt);
    check();
    await options.publish(receipt, prior !== undefined);
    await save({ ...receipt, complete: true });
    return receipt.result;
  });
}
