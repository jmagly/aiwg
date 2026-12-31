// Only public verification happens here. The human's signer stays off the host.
import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto';
import { dirname, join } from 'node:path';
import { WORKER_INVOCATION_MARKER } from '../config/worker-invocation-marker.mjs';
import { WORKER_GROUP_MARKER, WORKER_WORKSPACE_MARKER } from '../config/worker-attribution.mjs';
import { signingPreflight } from './host-registry/environment.mjs';
import { assertAccount, checkedAncestors, checkedFile, checkedPolicyFile, fsyncDirectory } from './host-registry/files.mjs';
import { directoryIdentity } from './host-registry/identity.mjs';
import { parseProtectedJson } from './host-registry/json.mjs';
import { runtime } from './host-registry/runtime.mjs';

const purposes = ['effect.keys.adopt', 'effect.decision.record'] as const;
export type ApprovalPurpose = typeof purposes[number];
const schema = 'aiwg.detached-human-approval.v1';
const lifetime = 15 * 60_000;
const validHostId = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id);
const noncePattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export interface ApprovalAnchor { path: string; uid: number }
export interface HumanApproval<T = unknown> {
  schema: typeof schema;
  purpose: ApprovalPurpose;
  host: string;
  hostId: string;
  account: { uid: number; homedir: string };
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

function readPolicy({ path, uid }: ApprovalAnchor = runtime.approvalAnchor) {
  const recheck = checkedAncestors(dirname(path), uid);
  const root = runtime.fs.lstatSync('/');
  if (!root.isDirectory() || (uid === 0 && root.uid !== 0) || root.mode & 0o022) throw new Error('UNSAFE_HUMAN_APPROVERS');
  const policy = parseProtectedJson(checkedPolicyFile(path, uid));
  recheck();
  if (policy?.schema !== 'aiwg.human-approvers.v1' || !validHostId(policy.hostId)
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

export function createHumanApproval<T>(purpose: ApprovalPurpose, project: string, details: T, keyId?: string,
  trust?: ApprovalAnchor, nonce: string = randomUUID(), issuedAt = new Date().toISOString()): HumanApproval<T> {
  const { hostId, fingerprint } = approver(purpose, keyId, trust);
  return { schema, purpose, host: runtime.hostname(), hostId, account: assertAccount().account, project, nonce, issuedAt,
    expiresAt: new Date(Date.parse(issuedAt) + lifetime).toISOString(), approverKeyId: fingerprint, details };
}

export function assertHumanApprovalHost(): void {
  if ([WORKER_INVOCATION_MARKER, WORKER_GROUP_MARKER, WORKER_WORKSPACE_MARKER, 'AIWG_CONFINED', 'AIWG_WORKER']
    .some(key => Object.hasOwn(process.env, key))) throw new Error('WORKER_HOST_AUTHORITY_REFUSED');
  signingPreflight();
}

function assertScope(plan: HumanApproval, purpose: ApprovalPurpose, project: string): void {
  assertHumanApprovalHost();
  if (plan?.schema !== schema || !purposes.includes(purpose) || plan.purpose !== purpose || plan.host !== runtime.hostname()
    || !project || plan.project !== project || typeof project !== 'string'
    || !canonicalApprovalBytes(plan.account).equals(canonicalApprovalBytes(assertAccount().account))
    || typeof plan.nonce !== 'string' || !noncePattern.test(plan.nonce)
    || typeof plan.approverKeyId !== 'string' || !Object.hasOwn(plan, 'details')
    || !validHostId(plan.hostId) || Object.keys(plan).length !== 11) throw new Error('APPROVAL_SCOPE_MISMATCH');
}

// Only for matching an already protected claim. This cannot authorize publication.
export function assertClaimScope(plan: HumanApproval, purpose: ApprovalPurpose, project: string, trust?: ApprovalAnchor): void {
  assertScope(plan, purpose, project);
  if (plan.hostId !== readPolicy(trust).hostId) throw new Error('APPROVAL_SCOPE_MISMATCH');
}

export function verifyHumanApproval(plan: HumanApproval, signature: string, purpose: ApprovalPurpose, project: string, trust?: ApprovalAnchor): void {
  assertScope(plan, purpose, project);
  const { key, hostId } = approver(purpose, plan.approverKeyId, trust);
  if (plan.hostId !== hostId) throw new Error('APPROVAL_SCOPE_MISMATCH');
  const bytes = Buffer.from(signature.trim(), 'base64');
  if (bytes.length !== 64 || bytes.toString('base64') !== signature.trim()
    || !verify(null, canonicalApprovalBytes(plan), key, bytes)) throw new Error('INVALID_HUMAN_SIGNATURE');
  // Sample the clock last, including on the synchronous pre-rename path.
  const issued = Date.parse(plan.issuedAt), expires = Date.parse(plan.expiresAt), now = Date.now();
  if (!(issued <= now && now < expires && expires - issued <= lifetime)
    || new Date(issued).toISOString() !== plan.issuedAt || new Date(expires).toISOString() !== plan.expiresAt) throw new Error('APPROVAL_TIME_INVALID');
}

// Lock the stable directory so atomic policy replacement cannot change the lock inode.
// Linux flock(2) follows the open file description inherited as fd 3. The parent
// keeps it open through the registry rename and directory sync.
export function withApprovalPolicyLock(publish: () => void, { path, uid }: ApprovalAnchor = runtime.approvalAnchor): void {
  const fs = runtime.fs, parent = dirname(path);
  const recheck = checkedAncestors(parent, uid);
  const fd = fs.openSync(parent, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try {
    try {
      runtime.exec('/usr/bin/flock', ['--shared', '--timeout', '3', '3'],
        { cwd: '/', env: { LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'pipe', fd] });
    } catch { throw new Error('HUMAN_APPROVERS_LOCK_UNAVAILABLE'); }
    const opened = fs.fstatSync(fd), named = fs.lstatSync(parent);
    recheck();
    if (opened.dev !== named.dev || opened.ino !== named.ino) throw new Error('UNSAFE_HUMAN_APPROVERS');
    publish();
  } finally { fs.closeSync(fd); }
}

export function approvalStatePath(nonce: string): string {
  if (!noncePattern.test(nonce)) throw new Error('INVALID_APPROVAL_NONCE');
  return join(assertAccount().account.homedir, '.config/aiwg/human-approval-state', nonce);
}

// O_EXCL is the point of consumption. An interrupted claim stays spent even without a journal.
export function consumeHumanApproval(plan: HumanApproval, signature: string, purpose: ApprovalPurpose, project: string, trust?: ApprovalAnchor): void {
  verifyHumanApproval(plan, signature, purpose, project, trust);
  const { account, context } = assertAccount(), fs = runtime.fs;
  const file = approvalStatePath(plan.nonce), parent = dirname(file);
  checkedAncestors(account.homedir, account.uid);
  for (const path of [dirname(dirname(parent)), dirname(parent), parent]) {
    try {
      fs.mkdirSync(path, { mode: 0o700 });
      if (path === parent) fs.chmodSync(path, 0o700);
      fsyncDirectory(dirname(path));
    }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    checkedAncestors(path, account.uid, path === parent ? path : undefined);
  }
  directoryIdentity(parent, context);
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
