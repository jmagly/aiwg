// Fail closed on CI for the exact PR head, combining GitHub statuses and check runs.
import type { ResolvedDelivery } from '../config/aiwg-config.js';
import type { LiveIssueClient } from '../issues/live.js';

type CiState = 'green' | 'failing' | 'pending' | 'missing' | 'unknown';
interface CombinedStatus { state?: string; total_count?: number; statuses?: unknown[] }
interface CheckRun { status?: string; conclusion?: string | null }
interface CheckPage { total_count: number; check_runs: CheckRun[] }

function statusState(status: CombinedStatus): CiState {
  const count = status.total_count ?? status.statuses?.length;
  if (count === 0) return 'missing';
  if (!Number.isInteger(count) || count! < 0) return 'unknown';
  if (status.state === 'success') return 'green';
  if (status.state === 'failure' || status.state === 'error') return 'failing';
  return status.state === 'pending' ? 'pending' : 'unknown';
}

async function githubChecks(client: LiveIssueClient, sha: string): Promise<CiState> {
  const states: CiState[] = [];
  let seen = 0;
  for (let page = 1; page <= 100; page++) {
    const result = await client.repositoryRequest<CheckPage>('GET', `/commits/${sha}/check-runs?filter=latest&per_page=100&page=${page}`);
    if (!Number.isInteger(result.total_count) || result.total_count < 0 || !Array.isArray(result.check_runs)) return 'unknown';
    for (const run of result.check_runs) {
      // Skipped and neutral checks ran no verification: they neither block nor count as green.
      states.push(run.status !== 'completed' ? 'pending' : run.conclusion === 'success' ? 'green'
        : run.conclusion === 'skipped' || run.conclusion === 'neutral' ? 'missing'
        : ['failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure', 'stale'].includes(run.conclusion ?? '') ? 'failing' : 'unknown');
    }
    seen += result.check_runs.length;
    if (seen >= result.total_count) return aggregate(states);
    if (result.check_runs.length === 0) return 'unknown';
  }
  return 'unknown';
}

function aggregate(states: CiState[]): CiState {
  const present = states.filter(state => state !== 'missing');
  if (!present.length) return 'missing';
  for (const state of ['failing', 'unknown', 'pending'] as const) if (present.includes(state)) return state;
  return 'green';
}

export async function requireGreenCi(client: LiveIssueClient, sha: string, policy: ResolvedDelivery): Promise<void> {
  if (!policy.require_ci_green || policy.ci_timing === 'after-merge') return;
  const refusal = (state: string) => new Error(`CI state=${state} for commit ${sha}; merge refused by delivery.require_ci_green=true and delivery.ci_timing=before-merge`);
  let state: CiState;
  try {
    const status = await client.repositoryRequest<CombinedStatus>('GET', `/commits/${sha}/status`);
    const states = [statusState(status)];
    if (client.provider === 'github') states.push(await githubChecks(client, sha));
    state = aggregate(states);
  } catch {
    // Do not echo server text or credentials in policy refusals.
    throw refusal('api-error');
  }
  if (state !== 'green') throw refusal(state);
}
