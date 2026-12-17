// Deterministic, public-label-derived throwaway vectors for historical trust readers.
import { checkPrimeSync, constants, createECDH, createHash, createPrivateKey, createPublicKey, privateEncrypt, sign, type KeyObject } from 'node:crypto';
import { authorizationRoot } from './authorization-trust.js';
import { canonicalJson, trustRootSigningBytes, type ArtifactTrustRoot } from '../../../src/security/artifact-trust.js';
import { testKey } from '../../unit/effects/helpers.js';

const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest();
const integer = (bytes: Uint8Array) => BigInt(`0x${Buffer.from(bytes).toString('hex')}`);
function bytes(value: bigint, length?: number): Buffer {
  let hex = value.toString(16); if (hex.length % 2) hex = `0${hex}`;
  return Buffer.from(length ? hex.padStart(length * 2, '0') : hex, 'hex');
}
function inverse(value: bigint, modulus: bigint): bigint {
  let a = value, b = modulus, x = 1n, y = 0n;
  while (b) { const q = a / b; [a, b] = [b, a % b]; [x, y] = [y, x - q * y]; }
  return (x % modulus + modulus) % modulus;
}
export const p256Order = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
export function p256Key(label = 'root'): KeyObject {
  const d = hash(`aiwg-public-test-p256/${label}`), ecdh = createECDH('prime256v1'); ecdh.setPrivateKey(d);
  const point = ecdh.getPublicKey();
  return createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: d.toString('base64url'),
    x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } });
}
export function p256Der(r: bigint, s: bigint): Buffer {
  const part = (n: bigint) => { let b = bytes(n); if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]); return Buffer.concat([Buffer.from([2, b.length]), b]); };
  const body = Buffer.concat([part(r), part(s)]); return Buffer.concat([Buffer.from([0x30, body.length]), body]);
}
export function p256Scalars(signature: Buffer): [bigint, bigint] {
  const length = signature[3], offset = 4 + length;
  return [integer(signature.subarray(4, offset)), integer(signature.subarray(offset + 2))];
}
export function p256Sign(payload: Buffer, key: KeyObject): Buffer {
  // Deterministic nonce is for synthetic vectors only; no real keys enter this builder.
  const d = Buffer.from(key.export({ format: 'jwk' }).d!, 'base64url');
  const k = integer(hash(Buffer.concat([Buffer.from('aiwg-test-nonce/'), d, payload]))) % (p256Order - 1n) + 1n;
  const ecdh = createECDH('prime256v1'); ecdh.setPrivateKey(bytes(k, 32));
  const r = integer(ecdh.getPublicKey().subarray(1, 33)) % p256Order;
  return p256Der(r, inverse(k, p256Order) * (integer(hash(payload)) + r * integer(d)) % p256Order);
}
let rsa: KeyObject | undefined;
function rsaKey(): KeyObject {
  if (rsa) return rsa;
  const prime = (label: string) => {
    let n = integer(Buffer.concat(Array.from({ length: 4 }, (_, i) => hash(`aiwg-test-rsa/${label}/${i}`)))) | (3n << 1022n) | 1n;
    while (!checkPrimeSync(n, { checks: 32 }) || (n - 1n) % 65537n === 0n) n += 2n;
    return n;
  };
  const p = prime('p'), q = prime('q'), d = inverse(65537n, (p - 1n) * (q - 1n));
  const field = (n: bigint) => bytes(n).toString('base64url');
  rsa = createPrivateKey({ format: 'jwk', key: { kty: 'RSA', n: field(p * q), e: field(65537n), d: field(d),
    p: field(p), q: field(q), dp: field(d % (p - 1n)), dq: field(d % (q - 1n)), qi: field(inverse(q, p)) } });
  return rsa;
}
function rsaSign(payload: Buffer, key: KeyObject): Buffer {
  // EMSA-PSS with a deterministic 32-byte test salt, verified by the production reader.
  const salt = hash('aiwg-public-test-salt'), h = hash(Buffer.concat([Buffer.alloc(8), hash(payload), salt]));
  const db = Buffer.concat([Buffer.alloc(190), Buffer.from([1]), salt]);
  const mask = Buffer.concat(Array.from({ length: 7 }, (_, i) => { const counter = Buffer.alloc(4); counter.writeUInt32BE(i); return hash(Buffer.concat([h, counter])); }));
  const masked = Buffer.from(db.map((b, i) => b ^ mask[i])); masked[0] &= 0x7f;
  return privateEncrypt({ key, padding: constants.RSA_NO_PADDING }, Buffer.concat([masked, h, Buffer.from([0xbc])]));
}
export type LegacyKind = 'ed25519' | 'p256' | 'compressed-ec' | 'rsa' | 'sigstore';
export function legacyTrust(kind: LegacyKind) {
  const key = kind === 'rsa' ? rsaKey() : kind === 'p256' || kind === 'compressed-ec' ? p256Key() : testKey('trust-root');
  const root = authorizationRoot();
  const identity = root.signed.identities[0]; if (identity.kind !== 'public-key') throw new Error('fixture identity');
  identity.algorithm = kind === 'rsa' ? 'rsa-pss-sha256' : kind === 'p256' || kind === 'compressed-ec' ? 'ecdsa-p256-sha256' : 'ed25519';
  let spki = createPublicKey(key).export({ format: 'der', type: 'spki' });
  if (kind === 'compressed-ec') {
    const point = spki.subarray(-65); const compressed = Buffer.concat([Buffer.from([2 | (point[64] & 1)]), point.subarray(1, 33)]);
    spki = Buffer.concat([Buffer.from('3039301306072a8648ce3d020106082a8648ce3d030107032200', 'hex'), compressed]);
  }
  identity.publicKey = spki.toString('base64');
  root.signed.policy = { name: 'legacy policy', requireMaterialDigests: true, maxFreezeSeconds: 3600,
    allowPolicyExempt: [{ assetTypes: ['documentation'], namespaces: ['legacy/docs'], channels: ['stable'] }],
    marketplace: { evidenceMode: 'cross-asset-required', legacySignatureMigrationGate: true, recursiveDependencies: 'required' } };
  root.signed.revocations.push({ identityId: 'operator@example.test', effectiveAt: '2027-01-01T00:00:00Z', compromisedFrom: '2026-12-31T00:00:00Z',
    compromisedUntil: '2027-01-02T00:00:00Z', reason: 'historical scoped compromise', scope: { assetTypes: ['authorization-grant'], namespaces: ['legacy/docs'], channels: ['standard'] } });
  if (kind === 'sigstore') {
    root.signed.identities.push({ id: 'release-ci', independenceGroup: 'ci', kind: 'sigstore', profile: 'legacy-public',
      subjectAlternativeName: '^https://example[.]test/release$', issuer: '^https://issuer[.]test$' });
    root.signed.sigstoreProfiles.push({ id: 'legacy-public', trustedRoot: { mediaType: 'synthetic-offline-trust' }, tlogThreshold: 1, ctlogThreshold: 1, timestampThreshold: 1 });
    root.signed.delegations.push({ id: 'release', parent: 'root', keyIds: ['release-ci'], threshold: 1,
      scope: { assetTypes: ['documentation'], namespaces: ['legacy/docs'], channels: ['stable'] } });
  }
  const signBody = (body: ArtifactTrustRoot) => {
    const payload = trustRootSigningBytes(body);
    const signature = identity.algorithm === 'ed25519' ? sign(null, payload, key) : identity.algorithm === 'rsa-pss-sha256' ? rsaSign(payload, key) : p256Sign(payload, key);
    body.signatures = [{ identityId: 'root', sig: signature.toString('base64') }];
    return Buffer.from(`${canonicalJson(body)}\n`);
  };
  return { root, key, signBody, bytes: signBody(root) };
}
