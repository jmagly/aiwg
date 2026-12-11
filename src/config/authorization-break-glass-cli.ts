// CLI proposals never impersonate native confirmation. Review outcomes use a trust-root principal key.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { getProjectDir } from './aiwg-config.js';
import { prepareAuthorizationGrant, type GrantProposal } from '../policy/authorization-capture.js';
import { recordBreakGlassReview, type ReviewOutcome } from '../policy/break-glass-review.js';

export const breakGlassUsage = `aiwg config authorization break-glass
  issue --scope-file FILE --reason REASON --expires-at TIME --action-digest SHA256 --delegation-ref ID [--max-uses N] [--target DIRECTORY]
  review <id> --outcome accepted|remediated|rejected --note NOTE [--target DIRECTORY]
Issue validates a proposal but requires aiwg_authorization_grant_request with native MCP
confirmation to create the grant. Headless/agent CLI invocations cannot issue grants.
Scope JSON: categories, targets (repo:NAME), environments, resources, verbs, maxImpact.
No missing input prompts. Review notes are retained as digests in signed effect receipts.`;

export async function authorizationBreakGlassCli(args: string[], cwd: string) {
  if (!args.length || args.includes('--help')) { console.log(breakGlassUsage); return; }
  const [operation, ...rest] = args;
  const grantId = operation === 'review' && rest[0] && !rest[0].startsWith('-') ? rest.shift() : undefined;
  const flags: Record<string, string> = {};
  const allowed = operation === 'issue' ? ['--scope-file', '--reason', '--expires-at', '--action-digest', '--delegation-ref', '--max-uses']
    : operation === 'review' ? ['--outcome', '--note'] : [];
  if (!['issue', 'review'].includes(operation)) throw new Error('Unknown break-glass operation');
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === '--json' && !flags[flag]) { flags[flag] = 'true'; continue; }
    const value = rest[++i];
    if (![...allowed, '--target'].includes(flag) || !value || value.startsWith('--') || flags[flag]) throw new Error('Invalid break-glass option or missing value');
    flags[flag] = value;
  }
  const target = resolve(getProjectDir({ cwd }, rest));
  if (operation === 'review') {
    if (!grantId || !flags['--outcome'] || !flags['--note']) throw new Error('Review requires ID, --outcome and --note');
    console.log(JSON.stringify(await recordBreakGlassReview(target, grantId, flags['--outcome'] as ReviewOutcome, flags['--note']), null, 2));
    return;
  }
  for (const flag of ['--scope-file', '--reason', '--expires-at', '--action-digest', '--delegation-ref']) {
    if (!flags[flag]?.trim()) throw new Error(`${flag} is required`);
  }
  if (flags['--max-uses'] && !/^[1-9][0-9]*$/.test(flags['--max-uses'])) throw new Error('--max-uses requires a positive integer');
  const scope = await readFile(resolve(cwd, flags['--scope-file']), 'utf8').then(JSON.parse).catch(() => null);
  const fields = ['categories', 'targets', 'environments', 'resources', 'verbs', 'maxImpact'];
  if (!scope || typeof scope !== 'object' || Object.keys(scope).some(k => !fields.includes(k))) throw new Error('Invalid scope fields');
  const proposal: GrantProposal = { ...scope, tier: 'break-glass', reason: flags['--reason'], expiresAt: flags['--expires-at'],
    actionDigest: flags['--action-digest'], delegationRef: flags['--delegation-ref'],
    ...(flags['--max-uses'] ? { maxUses: Number(flags['--max-uses']) } : {}) };
  await prepareAuthorizationGrant(target, proposal, { id: 'cli-proposal', sessionId: 'cli-proposal' });
  throw new Error('native-confirmation-required: request tier break-glass with aiwg_authorization_grant_request on a native MCP form client; CLI proposals never create grants');
}
