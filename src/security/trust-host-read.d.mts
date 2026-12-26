import type { HostRegistry, HostProject } from '../effects/host-registry/schema-types.js';
import type { ArtifactTrustState } from './artifact-trust-types.js';
export interface PublicHostContext { registry: HostRegistry; project: HostProject; digest: string }
export class PublicHostReadError extends Error { constructor(code: string, exitCode?: number); code: string; exitCode: number }
export function publicWorkerChannel(): boolean;
export function readPublicHostContext(workspace: string, required?: boolean): PublicHostContext | null;
export function verificationHostContext(workspace: string, rootFile: string, stateFile: string, rootBytes: Uint8Array,
  state: ArtifactTrustState | undefined, explicit?: boolean): { mode: 'host-accepted' | 'public-read-only'; context: PublicHostContext | null };
export function approvalPublicIdentity(workspace: string, principal: string, tier: 'standard' | 'administrative', prospective?: string,
  context?: PublicHostContext): { publicSpkiDer: string; project: string };
