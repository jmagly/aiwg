// Public non-time repair uses the existing captured all-consumer writer and its exact protected proposal.
import { isAbsolute } from 'node:path';
import { getConfigPath, type AiwgConfig } from './aiwg-config.js';
import { readPublicFile, parsePublicJson } from '../security/trust-public-io.js';
import { validateHitlPolicy } from '../policy/hitl-validation.js';
import { loadOperationProposal } from '../effects/host-registry/proposal.js';
import { operationOutput } from '../effects/host-registry/operation.js';
import { authorizeOperation } from '../effects/host-registry/authorize.js';
import { parseRegistryArgs } from '../effects/host-registry/arguments.js';
import { writeCapturedPolicyConfig } from './host-policy-write.js';
export async function policyValueFileArgs(args: string[]): Promise<void> {
  const flags = new Map<string, string>();
  for (let index = 1; index < args.length; index++) {
    const flag = args[index];
    if (!['--target', '--key', '--value-file', '--authorize', '--dry-run'].includes(flag) || flags.has(flag)) throw new Error('Unknown or duplicate policy value-file flag');
    const value = flag === '--dry-run' ? 'true' : args[++index];
    if (!value || value.startsWith('--') || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(`Missing policy value-file flag: ${flag}`);
    flags.set(flag, value);
  }
  if (flags.get('--key') !== 'authorization.hitl') throw new Error('Expected --key authorization.hitl');
  const digest = flags.get('--authorize');
  if (digest && !flags.has('--target') && !flags.has('--value-file')) {
    const prepared = await loadOperationProposal(digest);
    if (prepared.plan.operation !== 'policy-write') throw new Error('PROPOSAL_OPERATION_MISMATCH');
    const result = flags.has('--dry-run') ? operationOutput(prepared, true) : await authorizeOperation(prepared, parseRegistryArgs(['--authorize', digest]));
    console.log(JSON.stringify(result)); return;
  }
  const target = flags.get('--target'), file = flags.get('--value-file');
  if (!target || !file || !isAbsolute(target) || !isAbsolute(file)) throw new Error('Expected --target ABS --value-file ABS; file contains the HITL value only');
  const policy = parsePublicJson(readPublicFile(file, 1024 * 1024));
  const errors = validateHitlPolicy(policy); if (errors.length) throw new Error(`INVALID_POLICY_VALUE: ${errors.join(', ')}`);
  const candidate = parsePublicJson(readPublicFile(getConfigPath(target))) as AiwgConfig;
  if (!candidate.authorization?.hitl) throw new Error('EXISTING_CAPTURED_POLICY_REQUIRED');
  candidate.authorization.hitl = policy as NonNullable<AiwgConfig['authorization']>['hitl'];
  const result = await writeCapturedPolicyConfig(target, candidate, { dryRun: flags.has('--dry-run'), ...(digest ? { digest } : {}) });
  if (!result) throw new Error('EXISTING_CAPTURED_POLICY_REQUIRED');
  console.log(JSON.stringify(result));
}
