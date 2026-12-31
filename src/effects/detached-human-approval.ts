// Only public verification happens here. The human's signer stays off the host.
import { createHash, createPublicKey, randomUUID, randomBytes, verify } from 'node:crypto';
import { dirname, join } from 'node:path';
import { WORKER_INVOCATION_MARKER } from '../config/worker-invocation-marker.mjs';
import { WORKER_GROUP_MARKER, WORKER_WORKSPACE_MARKER } from '../config/worker-attribution.mjs';
import { isRecord } from '../security/artifact-trust.js';
import { integrityError } from './errors.js';
import { withSourceStateLock } from './source-state-lock.js';
import { replaceFile } from './store.js';
import { assertSigningBoundary, assertSigningPlatform, signingPreflight } from './host-registry/environment.mjs';
import { assertAccount, checkedAncestors, checkedFile, checkedPolicyFile, fsyncDirectory, missing } from './host-registry/files.mjs';
import { directoryIdentity } from './host-registry/identity.mjs';
import { parseProtectedJson } from './host-registry/json.mjs';
import { runtime } from './host-registry/runtime.mjs';

const purposes = ['effect.keys.adopt', 'effect.decision.record'] as const;
export type ApprovalPurpose = typeof purposes[number];
const schema = 'aiwg.detached-human-approval.v1';
const lifetime = 15 * 60_000;
const hex256 = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id);
const noncePattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export interface ApprovalAnchor { path: string; uid: number }
export interface HumanApproval<T = unknown, Account = { uid: number; homedir: string }> {
  schema: typeof schema;
  purpose: ApprovalPurpose;
  host: string;
  hostId: string;
  account: Account;
  project: string;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
  approverKeyId: string;
  details: T;
}

export function canonicalApprovalBytes(value: unknown): Buffer {
  const parents = new Set<object>();
  const invalid = (): never => { throw new Error('APPROVAL_NON_JSON'); };
  function encode(x: unknown): string {
    if (x === null || typeof x === 'string' || typeof x === 'boolean' || Number.isFinite(x)) return JSON.stringify(x);
    if (typeof x !== 'object' || parents.has(x)) return invalid();
    parents.add(x);
    const array = Array.isArray(x);
    if (!array && ![Object.prototype, null].includes(Object.getPrototypeOf(x))) return invalid();
    const keys = Object.keys(x);
    if (Reflect.ownKeys(x).length !== keys.length + Number(array)
      || array && (keys.length !== x.length || keys.some((key, i) => key !== String(i)))) return invalid();
    const entries = (array ? keys : keys.sort()).map(key => {
      const descriptor = Object.getOwnPropertyDescriptor(x, key)!;
      if (!('value' in descriptor)) return invalid();
      return (array ? '' : JSON.stringify(key) + ':') + encode(descriptor.value);
    });
    parents.delete(x);
    return array ? '[' + entries.join(',') + ']' : '{' + entries.join(',') + '}';
  }
  return Buffer.from(encode(value), 'utf8');
}

export type HumanApprovalPlan<T> = HumanApproval<T, number>;
/** Only injected by in-process tests. The test directory stands in for the protected host root. */
export interface ApprovalTestHost { root: string }
const refused = (reason: string) => integrityError(reason, 'Detached human approval refused: ' + reason);

function decisionAnchor(test?: ApprovalTestHost): ApprovalAnchor {
  return test ? { path: join(test.root, 'human-approvers.json'), uid: assertAccount().account.uid } : runtime.approvalAnchor;
}

function readPolicy({ path, uid }: ApprovalAnchor = runtime.approvalAnchor) {
  const recheck = checkedAncestors(dirname(path), uid);
  const parent = runtime.fs.lstatSync(dirname(path));
  if (parent.uid !== uid) throw new Error('UNSAFE_HUMAN_APPROVERS');
  const root = runtime.fs.lstatSync('/');
  if (!root.isDirectory() || (uid === 0 && root.uid !== 0) || root.mode & 0o022) throw new Error('UNSAFE_HUMAN_APPROVERS');
  const policy = parseProtectedJson(checkedPolicyFile(path, uid));
  recheck();
  if (policy?.schema !== 'aiwg.human-approvers.v1' || !hex256(policy.hostId)
    || !Array.isArray(policy.approvers)) throw new Error('INVALID_HUMAN_APPROVERS');
  return policy;
}

function approver(purpose: ApprovalPurpose, keyId?: string, trust?: ApprovalAnchor) {
  const policy = readPolicy(trust);
  const seen = new Set<string>();
  const eligible = [];
  for (const row of policy.approvers) {
    if (typeof row?.publicKeyPem !== 'string' || !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\s*$/.test(row.publicKeyPem)
      || seen.has(row.keyId) || typeof row.revoked !== 'boolean' || !Array.isArray(row.purposes)
      || !row.purposes.every((p: ApprovalPurpose) => purposes.includes(p))) throw new Error('INVALID_HUMAN_APPROVERS');
    let key;
    try { key = createPublicKey(row.publicKeyPem); }
    catch { throw new Error('INVALID_HUMAN_APPROVERS'); }
    const fingerprint = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
    if (key.asymmetricKeyType !== 'ed25519' || fingerprint !== row.keyId) throw new Error('INVALID_HUMAN_APPROVERS');
    seen.add(fingerprint);
    if (!row.revoked && row.purposes.includes(purpose) && (keyId === undefined || keyId === fingerprint)) eligible.push({ key, fingerprint });
  }
  if (eligible.length !== 1) throw new Error('HUMAN_APPROVER_REQUIRED: select one authorized, unrevoked --approver-key-id');
  return { ...eligible[0], hostId: policy.hostId as string };
}

export function createAdoptionApproval<T>(purpose: ApprovalPurpose, project: string, details: T, keyId?: string,
  trust?: ApprovalAnchor, nonce: string = randomUUID(), issuedAt = new Date().toISOString()): HumanApproval<T> {
  assertHumanApprovalHost();
  if (purpose !== 'effect.keys.adopt') throw new Error('APPROVAL_SCOPE_MISMATCH');
  return envelope(purpose, project, details, approver(purpose, keyId, trust), assertAccount().account, nonce, issuedAt);
}

function envelope<T, Account>(purpose: ApprovalPurpose, project: string, details: T,
  { hostId, fingerprint }: ReturnType<typeof approver>, account: Account, nonce: string, issuedAt: string): HumanApproval<T, Account> {
  return { schema, purpose, host: runtime.hostname(), hostId, account, project, nonce, issuedAt,
    expiresAt: new Date(Date.parse(issuedAt) + lifetime).toISOString(), approverKeyId: fingerprint, details };
}

export function assertHumanApprovalHost(): void {
  if ([WORKER_INVOCATION_MARKER, WORKER_GROUP_MARKER, WORKER_WORKSPACE_MARKER, 'AIWG_CONFINED', 'AIWG_WORKER']
    .some(key => Object.hasOwn(process.env, key))) throw new Error('WORKER_HOST_AUTHORITY_REFUSED');
  assertDetachedHost();
  signingPreflight();
}

function assertScope(plan: HumanApproval, purpose: ApprovalPurpose, project: string): void {
  assertHumanApprovalHost();
  if (plan?.schema !== schema || purpose !== 'effect.keys.adopt' || plan.purpose !== purpose || plan.host !== runtime.hostname()
    || !project || plan.project !== project || typeof project !== 'string'
    || !canonicalApprovalBytes(plan.account).equals(canonicalApprovalBytes(assertAccount().account))
    || typeof plan.nonce !== 'string' || !noncePattern.test(plan.nonce)
    || typeof plan.approverKeyId !== 'string' || !Object.hasOwn(plan, 'details')
    || !hex256(plan.hostId) || Object.keys(plan).length !== 11) throw new Error('APPROVAL_SCOPE_MISMATCH');
}

// Only for matching an already protected claim. This cannot authorize publication.
export function assertClaimScope(plan: HumanApproval, purpose: ApprovalPurpose, project: string, trust?: ApprovalAnchor): void {
  assertScope(plan, purpose, project);
  if (plan.hostId !== readPolicy(trust).hostId) throw new Error('APPROVAL_SCOPE_MISMATCH');
}

export function verifyAdoptionApproval(plan: HumanApproval, signature: string, purpose: ApprovalPurpose, project: string, trust?: ApprovalAnchor): number {
  assertScope(plan, purpose, project);
  const { key, hostId } = approver(purpose, plan.approverKeyId, trust);
  if (plan.hostId !== hostId) throw new Error('APPROVAL_SCOPE_MISMATCH');
  if (!validSignature(plan, signature, key)) throw new Error('INVALID_HUMAN_SIGNATURE');
  // Sample the clock last, including on the synchronous pre-rename path.
  const at = Date.now();
  if (!inWindow(plan, at)) throw new Error('APPROVAL_TIME_INVALID');
  return at;
}

function validSignature(plan: unknown, signature: string, key: ReturnType<typeof createPublicKey>): boolean {
  const bytes = Buffer.from(signature.trim(), 'base64');
  return bytes.length === 64 && bytes.toString('base64') === signature.trim()
    && verify(null, canonicalApprovalBytes(plan), key, bytes);
}

function inWindow(plan: Pick<HumanApproval, 'issuedAt' | 'expiresAt'>, now: number): boolean {
  const issued = Date.parse(plan.issuedAt), expires = Date.parse(plan.expiresAt);
  return issued <= now && now < expires && expires - issued <= lifetime
    && new Date(issued).toISOString() === plan.issuedAt && new Date(expires).toISOString() === plan.expiresAt;
}

// Lock the stable directory so atomic policy replacement cannot change the lock inode.
// Linux flock(2) follows the open file description inherited as fd 3. The parent
// keeps it open through the registry rename and directory sync.
export function withApprovalPolicyLock(publish: () => void, { path, uid }: ApprovalAnchor = runtime.approvalAnchor, nonblocking = false): void {
  const fs = runtime.fs, parent = dirname(path);
  const recheck = checkedAncestors(parent, uid);
  const fd = fs.openSync(parent, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try {
    try {
      runtime.exec('/usr/bin/flock', nonblocking ? ['--shared', '--nonblock', '3'] : ['--shared', '--timeout', '3', '3'],
        { cwd: '/', env: { LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'pipe', fd] });
    } catch { throw new Error('HUMAN_APPROVERS_LOCK_UNAVAILABLE'); }
    const opened = fs.fstatSync(fd), named = fs.lstatSync(parent);
    recheck();
    if (opened.dev !== named.dev || opened.ino !== named.ino) throw new Error('UNSAFE_HUMAN_APPROVERS');
    publish();
  } finally { fs.closeSync(fd); }
}

export function approvalStatePath(nonce: string): string {
  if (typeof nonce !== 'string' || !noncePattern.test(nonce)) throw new Error('INVALID_APPROVAL_NONCE');
  return join(replayDirectory(assertAccount().account.homedir), nonce);
}

// O_EXCL is the point of consumption. An interrupted claim stays spent even without a journal.
export function consumeHumanApproval(plan: HumanApproval, signature: string, purpose: ApprovalPurpose, project: string, workspace: string, trust?: ApprovalAnchor): void {
  verifyAdoptionApproval(plan, signature, purpose, project, trust);
  const { account } = assertAccount(), fs = runtime.fs;
  const file = approvalStatePath(plan.nonce), parent = dirname(file);
  stateDirectory(workspace, undefined, true);
  const recheck = checkedAncestors(parent, account.uid, parent);
  let fd: number;
  try { fd = fs.openSync(file, 'wx', 0o600); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('HUMAN_APPROVAL_ALREADY_USED');
    throw error;
  }
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, canonicalApprovalBytes({ plan, signature: signature.trim() }));
    fs.fsyncSync(fd);
    recheck();
    fsyncDirectory(parent);
  } finally { fs.closeSync(fd); }
  checkedFile(file, account.uid, 4 * 1024 * 1024, true);
}

export function assertDetachedHost(env = process.env): void {
  assertSigningBoundary();
  assertSigningBoundary(env);
  assertSigningPlatform();
  for (const source of [process.env, env]) {
    if (Object.keys(source).some(key => /^AIWG_(?:CONFINED|WORKER(?:_|$)|RALPH_WORKER)/.test(key))) throw refused('worker-refused');
  }
}

export function withApprovalAuthority(test: ApprovalTestHost | undefined, commit: () => void): void {
  let entered = false;
  try {
    withApprovalPolicyLock(() => { entered = true; commit(); }, decisionAnchor(test), true);
  } catch (error) {
    if (entered) throw error;
    throw refused('approval-authority-lock');
  }
}

function trustedApprover(purpose: ApprovalPurpose, keyId?: string, test?: ApprovalTestHost) {
  assertDetachedHost();
  try {
    return approver(purpose, keyId, decisionAnchor(test));
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('HUMAN_APPROVER_REQUIRED:')) throw refused('human-approver-unavailable');
    throw refused('unsafe-human-trust');
  }
}

export function createHumanApproval<T>(purpose: ApprovalPurpose, project: string, details: T, now: number,
  keyId?: string, test?: ApprovalTestHost): HumanApprovalPlan<T> {
  return envelope(purpose, project, details, trustedApprover(purpose, keyId, test), assertAccount().account.uid,
    randomBytes(32).toString('hex'), new Date(now).toISOString());
}

function checkPlanShape(plan: HumanApprovalPlan<unknown>): void {
  if (!isRecord(plan) || !Object.hasOwn(plan, 'details') || !isRecord(plan.details) || typeof plan.issuedAt !== 'string'
    || typeof plan.expiresAt !== 'string') throw refused('approval-binding');
}

/** Also sampled immediately before publication, after signature verification. */
export function assertApprovalWindow(plan: HumanApprovalPlan<unknown>, at: number): void {
  checkPlanShape(plan);
  if (!inWindow(plan, at)) throw refused('approval-binding');
}

export function verifyHumanApproval(plan: HumanApprovalPlan<unknown>, signature: string, purpose: ApprovalPurpose,
  project: string, at: number, test?: ApprovalTestHost): void {
  assertApprovalWindow(plan, at);
  if (plan.schema !== schema || Object.keys(plan).length !== 11
    || plan.purpose !== purpose || plan.project !== project || plan.host !== runtime.hostname() || plan.account !== assertAccount().account.uid
    || typeof plan.nonce !== 'string' || !hex256(plan.nonce) || typeof plan.approverKeyId !== 'string'
    || typeof signature !== 'string') throw refused('approval-binding');
  const { key, hostId } = trustedApprover(purpose, plan.approverKeyId, test);
  if (plan.hostId !== hostId) throw refused('approval-binding');
  if (!validSignature(plan, signature, key)) throw refused('approval-signature');
}

// Both protocols share the private account directory. UUID claims are immutable,
// while 256-bit decision nonces have resumable .json receipts.
const replayDirectory = (home: string) => join(home, '.config/aiwg/human-approval-state');

function stateDirectory(project: string, test?: ApprovalTestHost, create = false) {
  assertDetachedHost();
  const { account: { uid, homedir }, context } = assertAccount();
  const fs = runtime.fs;
  const home = test?.root ?? homedir;
  const base = join(home, '.config/aiwg');
  const state = replayDirectory(home);
  if (state === project || state.startsWith(project + '/') || project.startsWith(state + '/') || project === '/') throw refused('state-in-project');
  checkedAncestors(home, uid);
  for (const path of [home, dirname(base), base, state]) {
    if (create && path !== home) {
      try {
        fs.mkdirSync(path, { mode: 0o700 });
        if (path === state) fs.chmodSync(path, 0o700);
        fsyncDirectory(dirname(path));
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    const stat = fs.lstatSync(path);
    if (!stat.isDirectory() || stat.uid !== uid || stat.mode & 0o022
      || path === state && (stat.mode & 0o7777) !== 0o700) throw refused('unsafe-approval-state');
    checkedAncestors(path, uid, path === state ? state : undefined);
  }
  directoryIdentity(state, context);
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
  if (typeof nonce !== 'string' || !hex256(nonce)) throw refused('approval-nonce');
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
export async function consumeDecisionApproval<T, R>(options: {
  plan: HumanApprovalPlan<T>; signature: string; purpose: ApprovalPurpose; project: string;
  now: () => number; test?: ApprovalTestHost;
  prepare: (at: string) => Promise<R>;
  /** Read-only evidence check. May finalize a pending receipt even after expiry. */
  alreadyPublished?: (receipt: ApprovalReceipt<T, R>) => Promise<boolean>;
  publish: (receipt: ApprovalReceipt<T, R>, recovering: boolean) => Promise<void>;
}): Promise<R> {
  const { plan, purpose, project, now, test } = options;
  if (purpose !== 'effect.decision.record') throw refused('approval-binding');
  const signature = options.signature.trim();
  const check = () => verifyHumanApproval(plan, signature, purpose, project, now(), test);
  // Authenticate before touching replay state. Expiry is enforced under the
  // lock before any new preparation or publication, including retries.
  checkPlanShape(plan);
  const initial = now();
  const expiredRetry = options.alreadyPublished && initial >= Date.parse(plan.expiresAt);
  verifyHumanApproval(plan, signature, purpose, project, expiredRetry ? Date.parse(plan.issuedAt) : initial, test);
  // Only an existing receipt can justify locking replay state after expiry.
  if (expiredRetry && !approvalReceipt(project, plan.nonce, test)) throw refused('approval-binding');
  const dir = stateDirectory(project, test, !expiredRetry);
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
