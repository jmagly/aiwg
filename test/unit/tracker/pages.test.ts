import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { trackerPages } from '../../../src/tracker/pages.js';
import { GiteaWorkItemClient } from '../../../src/jobs/gitea.js';

async function collect<T>(pages: AsyncIterable<T[]>): Promise<T[]> {
  const all: T[] = [];
  for await (const page of pages) all.push(...page);
  return all;
}
const numbers = (count: number) => Array.from({ length: count }, (_, index) => index + 1);

describe('trackerPages', () => {
  it.each([0, 1, 49, 50, 51, 92, 100])('reads all %i items from a server that returns 50 per page', async count => {
    const items = numbers(count);
    const read = vi.fn(async (page: number) => items.slice((page - 1) * 50, page * 50));
    expect(await collect(trackerPages(read, item => item))).toEqual(items);
    expect(read.mock.calls.length).toBeLessThanOrEqual(Math.ceil(count / 50) + 1);
  });

  it('ends when a list ignores the page number and repeats itself', async () => {
    const read = vi.fn(async () => numbers(34));
    expect(await collect(trackerPages(read, item => item))).toEqual(numbers(34));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('does not repeat an item that moved to the next page while reading', async () => {
    const pages = [[1, 2], [2, 3], []];
    expect(await collect(trackerPages(async page => pages[page - 1], item => item))).toEqual([1, 2, 3]);
  });

  it('reports a failed page instead of returning a partial list', async () => {
    await expect(collect(trackerPages(async page => {
      if (page === 2) throw new Error('page failed');
      return [1];
    }, item => item))).rejects.toThrow('page failed');
  });
});

describe('job tracker lists', () => {
  let root = '';
  afterEach(async () => { vi.unstubAllGlobals(); if (root) await rm(root, { recursive: true, force: true }); });

  it('reads every open issue and comment from a server that returns 50 per page', async () => {
    root = await mkdtemp(join(tmpdir(), 'aiwg-tracker-pages-'));
    const tokenFile = join(root, 'token');
    await writeFile(tokenFile, 'synthetic-token', { mode: 0o600 });
    vi.stubGlobal('fetch', async (input: string) => {
      const url = new URL(input);
      const page = Number(url.searchParams.get('page'));
      const body = url.pathname.endsWith('/comments')
        ? numbers(34).map(id => ({ id, user: { login: 'person' }, body: `c${id}`, created_at: '2026-01-01T00:00:00Z' }))
        : numbers(62).slice((page - 1) * 50, page * 50).map(number => ({ number, title: `i${number}`, labels: [{ name: 'ready' }] }));
      return new Response(JSON.stringify(body), { status: 200 });
    });
    const client = await GiteaWorkItemClient.create({ spec: { workItem: {
      baseUrl: 'https://tracker.invalid', repository: 'acme/project', tokenFile } } } as never);
    expect((await client.listOpenIssues(['ready'])).map(issue => issue.number)).toEqual(numbers(62));
    expect(await client.listComments(1)).toHaveLength(34);
  });
});
