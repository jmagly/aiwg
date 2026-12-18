// Shared actionable setup refusals for public authoring and host trust installation.
import { resolve } from 'node:path';
import { shellCommand } from '../effects/host-registry/arguments.js';
import type { HostOutput } from '../effects/host-registry/schema-types.js';
export function trustSetupGuidance(result: HostOutput, workspace: string): void {
  if (result.redacted || !['HOST_ACCEPTANCE_UNAVAILABLE', 'HOST_PROJECT_NOT_ENROLLED'].includes(result.reason)) return;
  result.reasonDetail = "This project isn't set up for signing on this computer yet.";
  result.remediationArgv = ['aiwg', 'effect', 'keys', 'status', '--workspace', resolve(workspace)];
}
export function renderHostTrustResult(result: HostOutput): string {
  return [result.reason, result.reasonDetail, result.diagnostic,
    ...(result.remediationArgv.length ? [`Next: ${shellCommand(result.remediationArgv)}`] : [])].filter(Boolean).join('\n');
}

export type TrustRootKind = 'accepted' | 'candidate' | 'initial';
export function expiredTrustRootGuidance(whichRoot: TrustRootKind): { reasonDetail: string; remediationArgv: string[] } {
  if (whichRoot === 'accepted') return {
    reasonDetail: 'The accepted root has expired; prepare the next version externally, then repin with the previous accepted pair and a separately checked candidate.',
    remediationArgv: ['aiwg', 'verify', 'trust', 'repin', '--help'],
  };
  return {
    reasonDetail: 'The signed root has expired; create a new draft with a later expiry and have it signed again.',
    remediationArgv: whichRoot === 'initial' ? ['aiwg', 'verify', 'trust', 'draft', 'init', '--help'] : [],
  };
}
