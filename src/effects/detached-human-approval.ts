// Only public verification happens here. The human's signer stays off the host.
import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto';
import { dirname, join } from 'node:path';
import { WORKER_INVOCATION_MARKER } from '../config/worker-invocation-marker.mjs';
import { WORKER_GROUP_MARKER, WORKER_WORKSPACE_MARKER } from '../config/worker-attribution.mjs';
import { readPublicFile } from '../security/trust-public-file.mjs';
import { signingPreflight } from './host-registry/environment.mjs';
import { assertAccount, checkedAncestors, checkedFile, fsyncDirectory } from './host-registry/files.mjs';
import { directoryIdentity } from './host-registry/identity.mjs';
import { parseProtectedJson } from './host-registry/json.mjs';
import { runtime } from './host-registry/runtime.mjs';

const purposes = ['effect.keys.adopt', 'effect.decision.record'] as const;
export type ApprovalPurpose = typeof purposes[number];
const schema = 'aiwg.detached-human-approval.v1';
const lifetime = 15 * 60_000;
const noncePattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const anchor = { path: '/etc/aiwg/human-approvers.json', uid: 0 };
export type ApprovalAnchor = typeof anchor;
export interface HumanApproval<T = unknown> {
  schema: typeof schema;
  purpose: ApprovalPurpose;
  host: string;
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

function approver(purpose: ApprovalPurpose, keyId?: string, { path, uid } = anchor) {
  const recheck = checkedAncestors(dirname(path), uid);
  const root = runtime.fs.lstatSync('/');
  if (!root.isDirectory() || (uid === 0 && root.uid !== 0) || root.mode & 0o022) throw new Error('UNSAFE_HUMAN_APPROVERS');
  const stat = runtime.fs.lstatSync(path);
  if (stat.uid !== uid || stat.mode & 0o022 || !stat.isFile() || stat.nlink !== 1) throw new Error('UNSAFE_HUMAN_APPROVERS');
  const policy = parseProtectedJson(readPublicFile(path, 1024 * 1024));
  const after = runtime.fs.lstatSync(path);
  recheck();
  if (stat.dev !== after.dev || stat.ino !== after.ino || stat.ctimeMs !== after.ctimeMs
    || policy?.schema !== 'aiwg.human-approvers.v1' || !Array.isArray(policy.approvers)) throw new Error('INVALID_HUMAN_APPROVERS');
  const seen = new Set<string>();
  const eligible = [];
  for (const row of policy.approvers) {
    if (typeof row?.publicKeyPem !== 'string' || !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\s*$/.test(row.publicKeyPem)
      || seen.has(row.keyId) || typeof row.revoked !== 'boolean' || !Array.isArray(row.purposes)
      || !row.purposes.every((p: ApprovalPurpose) => purposes.includes(p))) throw new Error('INVALID_HUMAN_APPROVERS');
    const key = createPublicKey(row.publicKeyPem);
    const fingerprint = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
    if (key.asymmetricKeyType !== 'ed25519' || fingerprint !== row.keyId) throw new Error('INVALID_HUMAN_APPROVERS');
    seen.add(fingerprint);
    if (!row.revoked && row.purposes.includes(purpose) && (keyId === undefined || keyId === fingerprint)) eligible.push({ key, fingerprint });
  }
  if (eligible.length !== 1) throw new Error('HUMAN_APPROVER_REQUIRED: select one authorized, unrevoked --approver-key-id');
  return eligible[0];
}

export function createHumanApproval<T>(purpose: ApprovalPurpose, project: string, details: T, keyId?: string,
  trust?: ApprovalAnchor, nonce: string = randomUUID(), issuedAt = new Date().toISOString()): HumanApproval<T> {
  return { schema, purpose, host: runtime.hostname(), account: assertAccount().account, project, nonce, issuedAt,
    expiresAt: new Date(Date.parse(issuedAt) + lifetime).toISOString(), approverKeyId: approver(purpose, keyId, trust).fingerprint, details };
}

export function assertHumanApprovalHost(): void {
  if ([WORKER_INVOCATION_MARKER, WORKER_GROUP_MARKER, WORKER_WORKSPACE_MARKER, 'AIWG_CONFINED', 'AIWG_WORKER']
    .some(key => Object.hasOwn(process.env, key))) throw new Error('WORKER_HOST_AUTHORITY_REFUSED');
  signingPreflight();
}

export function verifyHumanApproval(plan: HumanApproval, signature: string, purpose: ApprovalPurpose, project: string, trust?: ApprovalAnchor): void {
  assertHumanApprovalHost();
  if (plan?.schema !== schema || !purposes.includes(purpose) || plan.purpose !== purpose || plan.host !== runtime.hostname()
    || !project || plan.project !== project || typeof project !== 'string'
    || !canonicalApprovalBytes(plan.account).equals(canonicalApprovalBytes(assertAccount().account))
    || typeof plan.nonce !== 'string' || !noncePattern.test(plan.nonce)
    || typeof plan.approverKeyId !== 'string' || !Object.hasOwn(plan, 'details') || Object.keys(plan).length !== 10) throw new Error('APPROVAL_SCOPE_MISMATCH');
  const issued = Date.parse(plan.issuedAt), expires = Date.parse(plan.expiresAt), now = Date.now();
  if (!(issued <= now && now < expires && expires - issued <= lifetime)
    || new Date(issued).toISOString() !== plan.issuedAt || new Date(expires).toISOString() !== plan.expiresAt) throw new Error('APPROVAL_TIME_INVALID');
  const { key } = approver(purpose, plan.approverKeyId, trust);
  const bytes = Buffer.from(signature.trim(), 'base64');
  if (bytes.length !== 64 || bytes.toString('base64') !== signature.trim()
    || !verify(null, canonicalApprovalBytes(plan), key, bytes)) throw new Error('INVALID_HUMAN_SIGNATURE');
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
    try { fs.mkdirSync(path, { mode: 0o700 }); fsyncDirectory(dirname(path)); }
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
