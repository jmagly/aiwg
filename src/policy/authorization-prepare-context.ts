// Prospective enrollment runs the real capture preparer in a scope that forbids all host signing.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { PublicHostContext } from '../security/trust-host-read.mjs';
import type { ArtifactTrustRoot } from '../security/artifact-trust.js';
type CaptureContext = PublicHostContext & { root: ArtifactTrustRoot };
const identityRead = new AsyncLocalStorage<boolean>();
const prospective = new AsyncLocalStorage<{ workspace: string; context: CaptureContext }>();
export function capturePreparationContext(workspace: string): CaptureContext | undefined {
  const active = prospective.getStore(); return active?.workspace === workspace ? active.context : undefined;
}
export function assertCaptureSigningAllowed(): void {
  if (prospective.getStore()) throw new Error('CAPTURE_PREFLIGHT_SIGNING_FORBIDDEN');
}
/** Only signerIdentity may load a prospective handle; it returns public data and disposes the handle. */
export async function readCaptureIdentity<T>(read: () => Promise<T>): Promise<T> { return identityRead.run(true, read); }
export function assertCaptureProviderAllowed(): void {
  if (!identityRead.getStore()) assertCaptureSigningAllowed();
}
export async function withCapturePreparation<T>(workspace: string, context: CaptureContext, prepare: () => Promise<T>): Promise<T> {
  return prospective.run({ workspace, context }, prepare);
}
