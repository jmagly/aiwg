import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { bootstrapTrustRoot, publicKeyFingerprint, sha256, trustRootSigningBytes } from '../../../src/security/artifact-trust.js';
import { publicKeyAuthority } from '../../../src/security/artifact-trust-validation.js';
import type { ArtifactTrustRoot } from '../../../src/security/artifact-trust-types.js';
import { compileAccessRole } from '../../../src/roles/compile.js';

const spki = (key: KeyObject) => key.export({ format: 'der', type: 'spki' }) as Buffer;

/** The same P-256 key with its point in compressed form. */
function compressed(key: KeyObject): Buffer {
  const point = spki(key).subarray(-65);
  return Buffer.concat([
    Buffer.from('3039301306072a8648ce3d020106082a8648ce3d030107032200', 'hex'),
    Buffer.from([point[64] & 1 ? 3 : 2]), point.subarray(1, 33),
  ]);
}

/** The same RSA key labelled as RSA-PSS without parameters. */
function rsaPss(key: KeyObject): Buffer {
  const pkcs1 = key.export({ format: 'der', type: 'pkcs1' }) as Buffer;
  const wrap = (tag: number, body: Buffer) => {
    const size = body.length < 0x80 ? Buffer.from([body.length])
      : body.length < 0x100 ? Buffer.from([0x81, body.length]) : Buffer.from([0x82, body.length >> 8, body.length & 0xff]);
    return Buffer.concat([Buffer.from([tag]), size, body]);
  };
  const algorithm = wrap(0x30, Buffer.from('06092a864886f70d01010a', 'hex'));
  return wrap(0x30, Buffer.concat([algorithm, wrap(0x03, Buffer.concat([Buffer.from([0]), pkcs1]))]));
}

function rootOf(algorithm: 'ecdsa-p256-sha256' | 'rsa-pss-sha256' | 'ed25519', first: Buffer, second: Buffer): ArtifactTrustRoot {
  const scope = { assetTypes: ['authorization-grant'], namespaces: ['example/repo'], channels: ['standard'] };
  const identity = (id: string, key: Buffer) => ({
    id, independenceGroup: `custodian:${id}`, kind: 'public-key' as const, algorithm, publicKey: key.toString('base64'),
  });
  return {
    mediaType: 'application/vnd.aiwg.artifact-trust-root.v1+json',
    signed: {
      schemaVersion: 'aiwg.artifact-trust-root.v1', version: 1,
      issuedAt: '2026-01-01T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z',
      identities: [identity('alice', first), identity('bob', second)], sigstoreProfiles: [],
      root: { keyIds: ['alice', 'bob'], threshold: 2, scope }, delegations: [], revocations: [],
      policy: { name: 'test', requireMaterialDigests: true, maxFreezeSeconds: 86400, allowPolicyExempt: [] },
    },
    signatures: [],
  } as ArtifactTrustRoot;
}

function bootstrap(root: ArtifactTrustRoot) {
  const bytes = Buffer.from(JSON.stringify(root));
  return bootstrapTrustRoot(bytes, sha256(bytes), '2026-06-01T00:00:00Z');
}

describe('one key cannot stand for two signers', () => {
  it('refuses a P-256 key listed again with a compressed point', () => {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const root = rootOf('ecdsa-p256-sha256', spki(publicKey), compressed(publicKey));
    const sig = sign('sha256', trustRootSigningBytes(root), privateKey).toString('base64');
    root.signatures = [{ identityId: 'alice', sig }, { identityId: 'bob', sig }];
    expect(() => bootstrap(root)).toThrow(/duplicates cryptographic authority 'alice'/);
  });

  it('refuses an RSA key listed again as RSA-PSS', () => {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect(publicKeyFingerprint(spki(publicKey).toString('base64')))
      .not.toBe(publicKeyFingerprint(rsaPss(publicKey).toString('base64')));
    expect(() => bootstrap(rootOf('rsa-pss-sha256', spki(publicKey), rsaPss(publicKey)))).toThrow(/duplicates cryptographic authority 'alice'/);
  });

  it.each(['ec', 'rsa', 'ed25519'] as const)('still tells two different %s keys apart', type => {
    const create = () => type === 'ec' ? generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      : type === 'rsa' ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ed25519');
    const pairs = [create(), create()];
    const [first, second] = pairs.map(pair => spki(pair.publicKey).toString('base64'));
    expect(publicKeyAuthority(first)).toBe(publicKeyAuthority(first));
    expect(publicKeyAuthority(first)).not.toBe(publicKeyAuthority(second));
  });

  it('still accepts two P-256 signers with different keys, in either form', () => {
    const [alice, bob] = [0, 1].map(() => generateKeyPairSync('ec', { namedCurve: 'prime256v1' }));
    const root = rootOf('ecdsa-p256-sha256', spki(alice.publicKey), compressed(bob.publicKey));
    const bytes = trustRootSigningBytes(root);
    root.signatures = [{ identityId: 'alice', sig: sign('sha256', bytes, alice.privateKey).toString('base64') },
      { identityId: 'bob', sig: sign('sha256', bytes, bob.privateKey).toString('base64') }];
    expect(bootstrap(root).authorizedIdentities).toEqual(['alice', 'bob']);
  });
});

describe('a role path cannot name another role', () => {
  const role = (path: string) => `apiVersion: ops.aiwg.io/v1
kind: OpsRole
metadata:
  name: research
spec:
  description: Reads sources
  tools:
    allow: [Read]
    deny: []
  blast_radius_ceiling: low
  gates:
    required_for: [high]
  audit:
    level: verbose
  restrictions:
    allowed_paths: [${JSON.stringify(path)}]
`;
  it('refuses a role digest as an allowed path', () => {
    expect(() => compileAccessRole(role(`role:sha256:${'a'.repeat(64)}`))).toThrow(/cannot start with 'role:'/);
  });
  it.each(['src', 'roles', 'src/role:notes'])('still accepts %s', path => {
    expect(compileAccessRole(role(path)).permissions.allowedPaths).toContain(path);
  });
});
