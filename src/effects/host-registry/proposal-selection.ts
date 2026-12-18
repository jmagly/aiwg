// Authorization selectors locate an existing frozen preview; mutable command flags never reconstruct its attempt.
import { effectSession, openLedger } from '../host.js';
import { verifyLedger } from '../verify.js';
import { readAllSegments } from '../reader.js';
import { loadOperationProposal } from './proposal.js';
import { onlyFlags, type RegistryArgs } from './arguments.js';
import type { PreparedOperation } from './operation.js';
export async function selectedProposal(workspace: string, args: RegistryArgs): Promise<PreparedOperation | null> {
  let digest = args.flags.get('authorize');
  if (!digest && args.flags.has('grant')) {
    const ledger = openLedger(await effectSession(workspace, 'custom'));
    if (!(await verifyLedger(ledger)).ok) throw new Error('AUTHORIZATION_HISTORY_UNAVAILABLE');
    // This only selects a protected preview. Its ordinary old-authority resolver still validates the grant.
    const candidates = (await readAllSegments(ledger.paths())).flatMap(s => s.lines.flatMap(line => {
      const p = line.decoded?.statement.predicate;
      return p?.phase === 'intent' && p.authorizationGrant?.grantId === args.flags.get('grant') ? [p.authorizationGrant] : [];
    }));
    if (candidates.length !== 1) throw new Error('MATCHING_ADMINISTRATIVE_GRANT_REQUIRED');
    const selected = candidates[0];
    if (!selected || selected.apiVersion === 'authorization-grant.aiwg.io/v1' || !selected.actionDigest) throw new Error('MATCHING_ADMINISTRATIVE_GRANT_REQUIRED');
    digest = selected.actionDigest;
  }
  if (!digest) return null;
  onlyFlags(args, ['workspace', 'authorize', 'grant']);
  if (args.groups.length || args.delegations.length) throw new Error('AUTHORIZATION_SELECTS_EXACT_PROPOSAL: omit mutable candidate flags');
  const prepared = await loadOperationProposal(String(digest));
  if (prepared.project.workspace.path !== workspace) throw new Error('PROPOSAL_WORKSPACE_MISMATCH');
  return prepared;
}
