// Synthetic GitHub responses cover check-run aggregation and pagination without network access.
import { expect, it, vi } from 'vitest';
import { requireGreenCi } from '../../../src/delivery/ci.js';
import { resolveDelivery } from '../../../src/config/aiwg-config.js';
import type { LiveIssueClient } from '../../../src/issues/live.js';
const sha = 'a'.repeat(40);
const green = { status: 'completed', conclusion: 'success' };
const policy = resolveDelivery(undefined);

function github(status: unknown, pages: unknown[]) {
  const request = vi.fn(async (_method: string, suffix: string) => {
    if (suffix.endsWith('/status')) return status;
    const page = Number(new URL(suffix, 'http://fixture.invalid').searchParams.get('page'));
    if (pages[page - 1] instanceof Error) throw pages[page - 1];
    return pages[page - 1];
  });
  return { client: { provider: 'github', repositoryRequest: request } as unknown as LiveIssueClient, request };
}

it.each([
  ['green', green],
  ['failing', { status: 'completed', conclusion: 'failure' }],
  ['pending', { status: 'in_progress', conclusion: null }],
  ['missing', undefined],
  ['api-error', new Error('fixture API error')],
  ['missing', { status: 'completed', conclusion: 'neutral' }],
  ['missing', { status: 'completed', conclusion: 'skipped' }],
])('GitHub check runs with no commit statuses: %s', async (state, run) => {
  const { client } = github({ state: 'pending', total_count: 0 }, [run instanceof Error ? run : { total_count: run ? 1 : 0, check_runs: run ? [run] : [] }]);
  if (state === 'green') await expect(requireGreenCi(client, sha, policy)).resolves.toBeUndefined();
  else await expect(requireGreenCi(client, sha, policy)).rejects.toThrow(`state=${state} for commit ${sha}`);
});

it.each(['skipped', 'neutral'])('a %s check does not block a commit whose other checks are green', async conclusion => {
  const { client } = github({ state: 'pending', total_count: 0 }, [{ total_count: 2, check_runs: [green, { status: 'completed', conclusion }] }]);
  await expect(requireGreenCi(client, sha, policy)).resolves.toBeUndefined();
});

it.each(['failure', 'pending'])('green check runs cannot mask %s commit statuses', async state => {
  const { client } = github({ state, total_count: 1 }, [{ total_count: 1, check_runs: [green] }]);
  await expect(requireGreenCi(client, sha, policy)).rejects.toThrow(`state=${state === 'failure' ? 'failing' : state}`);
});

it('checks later pages even when the first 100 check runs are green', async () => {
  const { client, request } = github({ state: 'success', total_count: 1 }, [
    { total_count: 101, check_runs: Array(100).fill(green) },
    { total_count: 101, check_runs: [{ status: 'completed', conclusion: 'failure' }] },
  ]);
  await expect(requireGreenCi(client, sha, policy)).rejects.toThrow('state=failing');
  expect(request).toHaveBeenCalledWith('GET', `/commits/${sha}/check-runs?filter=latest&per_page=100&page=2`);
});

it.each([{}, { state: 'success' }, { state: 'success', total_count: -1 }])('refuses malformed commit status %j', async status => {
  const { client } = github(status, [{ total_count: 1, check_runs: [green] }]);
  await expect(requireGreenCi(client, sha, policy)).rejects.toThrow('state=unknown');
});

it.each([{}, { total_count: 1, check_runs: [] }])('refuses malformed or incomplete check pages %j', async page => {
  const { client } = github({ state: 'success', total_count: 1 }, [page]);
  await expect(requireGreenCi(client, sha, policy)).rejects.toThrow('state=unknown');
});
