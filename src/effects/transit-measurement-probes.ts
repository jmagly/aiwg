// Fixed qualification requests share the runtime session, credentials, transport and deadlines.
import { assertCaptureSigningAllowed } from '../policy/authorization-prepare-context.js';
import type { OpenBaoReply } from '../decision/openbao-transport.js';
import type { TransitProvider } from './transit-signer.js';
export interface TransitMeasurementHooks {
  probe?: 'identity' | 'acl' | 'version';
  observed?(value: { serverVersion?: string; versionRefusalStatus?: number; aclStatuses?: number[] }): void;
  dispatched?(path: string): void;
  cleaned?(result: { owned: boolean; revoked: boolean }): void;
}
type Request = (path: string, method: string, body?: string) => Promise<OpenBaoReply>;
const requireProbe = (ok: boolean, code: string) => { if (!ok) throw new Error(code); };
export async function transitMeasurementProbes(hooks: TransitMeasurementHooks, provider: TransitProvider, metadata: any, request: Request) {
  if (hooks.probe === 'identity') {
    // Route-scoped OpenAPI help is bounded below the runtime's 64 KiB response limit.
    // Its product title and version identify OpenBao without a local binary/version assertion.
    const reply = await request('/v1/sys/health?help=1', 'GET');
    const info = reply.json?.openapi?.info;
    requireProbe(reply.status === 200 && info?.title === 'OpenBao API'
      && typeof info.version === 'string' && /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+].*)?$/.test(info.version), 'TRANSIT_IDENTITY_FAILED');
    hooks.observed?.({ serverVersion: `OpenBao v${info.version}` });
  } else if (hooks.probe === 'acl') {
    // Never request private material: a nonexistent export version is read-only even
    // under an overbroad ACL. An allowed request fails qualification regardless of body.
    const paths: [string, string, string?][] = [
      [`/v1/${provider.mount}/export/signing-key/${provider.key}/aiwg-qualification-missing`, 'GET'],
      [`/v1/${provider.mount}/keys/aiwg-qualification-other`, 'GET'],
      // False is already required by metadataSpki. Reasserting it is idempotent;
      // never toggle export, backup, deletion or any version floor.
      [`/v1/${provider.mount}/keys/${provider.key}/config`, 'POST', JSON.stringify({ exportable: false })],
    ];
    const statuses: number[] = [];
    for (const [path, method, body] of paths) {
      const { status } = await request(path, method, body); statuses.push(status);
      hooks.observed?.({ aclStatuses: [...statuses] });
      requireProbe(status === 403, 'TRANSIT_ACL_FAILED');
    }
  } else if (hooks.probe === 'version') {
    assertCaptureSigningAllowed();
    // A future version cannot exist in the just-read metadata. A 200 (including
    // a fallback to latest) fails. OpenBao 2.7.3 returns 500 for an absent
    // version; accept 400/500 only with the subsequent successful pinned sign.
    requireProbe(Number.isSafeInteger(metadata.latest_version + 1), 'TRANSIT_VERSION_FAILED');
    const reply = await request(`/v1/${provider.mount}/sign/${provider.key}`, 'POST', JSON.stringify({
      input: Buffer.from('AIWG public missing-version probe v1').toString('base64'),
      key_version: metadata.latest_version + 1, prehashed: false,
    }));
    hooks.observed?.({ versionRefusalStatus: reply.status });
    requireProbe([400, 500].includes(reply.status), 'TRANSIT_VERSION_FAILED');
  }
}
