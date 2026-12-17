// Exact public SPKI containers are a parsing gate independent of adoption policy.
import { createPublicKey } from 'node:crypto';
import { decodeBase64, type PublicKeyTrustIdentity } from './artifact-trust.js';
export function validatePublicKeyMaterial(identity: PublicKeyTrustIdentity): void {
  // Gate public containers before the legacy permissive importer is reached.
  const raw = identity.publicKey.startsWith('-----') ? Buffer.from(identity.publicKey) : decodeBase64(identity.publicKey, 'public SPKI');
  let key;
  if (identity.publicKey.startsWith('-----')) {
    if (!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----\r?\n?$/.test(identity.publicKey)) throw new Error('Only public SPKI input is supported');
    key = createPublicKey(identity.publicKey);
    const pemDer = Buffer.from(identity.publicKey.replace(/-----BEGIN PUBLIC KEY-----|-----END PUBLIC KEY-----|\r|\n/g, ''), 'base64');
    if (!key.export({ format: 'der', type: 'spki' }).equals(pemDer)) throw new Error('Expected exact DER SPKI');
  } else {
    key = createPublicKey({ key: raw, type: 'spki', format: 'der' });
    if (!key.export({ format: 'der', type: 'spki' }).equals(raw)) throw new Error('Expected exact DER SPKI');
  }
  if ((identity.algorithm === 'ed25519' && key.asymmetricKeyType !== 'ed25519')
    || (identity.algorithm === 'ecdsa-p256-sha256' && key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
    || (identity.algorithm === 'rsa-pss-sha256' && !['rsa', 'rsa-pss'].includes(key.asymmetricKeyType ?? ''))) throw new Error('Public key algorithm mismatch');
}
