// Grouped ordinary renewal stays in config set and selects the exact protected attempt at apply time.
import { isAbsolute } from 'node:path';
import { preparePolicyRenewal } from './host-policy-renewal.js';
import { loadOperationProposal } from '../effects/host-registry/proposal.js';
import { operationOutput } from '../effects/host-registry/operation.js';
import { authorizeOperation } from '../effects/host-registry/authorize.js';
import { parseRegistryArgs } from '../effects/host-registry/arguments.js';
import type { AdoptionRenewalSource } from './adoption-renewal.js';
export async function renewPolicyReviewArgs(args: string[]): Promise<void> {
  const globals = new Map<string, string>(), groups: Map<string, string>[] = [];
  let group: Map<string, string> | undefined;
  for (let index = 1; index < args.length; index++) {
    const flag = args[index];
    if (['--renew-policy-review', '--dry-run'].includes(flag)) {
      if (globals.has(flag)) throw new Error(`Duplicate renewal flag: ${flag}`); globals.set(flag, 'true'); continue;
    }
    if (!['--key', '--target', '--reviewed-at', '--expires-at', '--expected-policy-digest', '--authorize'].includes(flag)) throw new Error(`Unknown renewal flag: ${flag}`);
    const value = args[++index];
    if (!value || value.startsWith('--') || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(`Missing renewal flag: ${flag}`);
    if (flag === '--target') { group = new Map(); groups.push(group); }
    const owner = ['--key', '--authorize'].includes(flag) ? globals : group;
    if (!owner || owner.has(flag)) throw new Error(`Duplicate or misplaced renewal flag: ${flag}`); owner.set(flag, value);
  }
  if (globals.get('--key') !== 'authorization.hitl' || !globals.has('--renew-policy-review')) throw new Error('Expected --key authorization.hitl --renew-policy-review');
  const sources: AdoptionRenewalSource[] = groups.map(group => {
    if (group.size !== 4 || !isAbsolute(group.get('--target')!)) throw new Error('Each renewal target needs absolute target, reviewed-at, expires-at, expected-policy-digest');
    return { target: group.get('--target')!, reviewedAt: group.get('--reviewed-at')!, expiresAt: group.get('--expires-at')!, expectedPolicyDigest: group.get('--expected-policy-digest')! };
  });
  const selected = globals.get('--authorize');
  const prepared = selected ? await loadOperationProposal(selected) : await preparePolicyRenewal(sources);
  if (prepared.plan.operation !== 'policy-renew') throw new Error('PROPOSAL_OPERATION_MISMATCH');
  if (!globals.has('--dry-run') && !selected) throw new Error('RENEWAL_PREVIEW_REQUIRED');
  if (selected && sources.length && sources.some(s => !prepared.plan.renewal!.sources.some(row => row.source.sourcePath === `${s.target}/.aiwg/aiwg.config`
    && row.source.beforeDigest === s.expectedPolicyDigest && row.afterReviewedAt === s.reviewedAt && row.afterExpiresAt === s.expiresAt))) throw new Error('RENEWAL_FROZEN_INPUT_MISMATCH');
  const result = globals.has('--dry-run') ? operationOutput(prepared, true) : await authorizeOperation(prepared, parseRegistryArgs(['--authorize', selected!]));
  console.log(JSON.stringify(result));
}
