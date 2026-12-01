// Verify Gitea title advice through plan/create using the existing loopback tracker.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../../../src/issues/cli.js';
import { readGitRemoteUrls } from '../../../src/tracker/project-inputs.js';
import { fakeTracker } from '../../fixtures/delivery/tracker.js';

vi.mock('../../../src/tracker/project-inputs.js', () => ({ readGitRemoteUrls: vi.fn(async () => ({})) }));

const body = ['TL;DR', 'Environment', 'Steps to reproduce', 'Expected behavior', 'Actual behavior',
  'Acceptance criteria', 'Related'].map(heading => `## ${heading}\n\nClarify capture naming.`).join('\n\n');

describe('Gitea issue title warnings (#4626)', () => {
  let root: string;
  let tracker: Awaited<ReturnType<typeof fakeTracker>>;
  let output: string[];
  const save = (remotes: Record<string, unknown>) => writeFile(join(root, '.aiwg/aiwg.config'),
    JSON.stringify({ version: '1.0', remotes: { ...remotes,
      tracker_actor: { login: 'operator', credential: { env: 'FIXTURE_4626_TOKEN' } },
    } }));
  const run = (operation: string, title: string, flags: string[] = []) => main([
    operation, '--title', title, '--body', body, '--json',
    '--repo', 'acme/project', '--api-url', tracker.url, ...flags,
  ], root);
  const result = () => JSON.parse(output.at(-1)!);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'aiwg-title-warning-'));
    await mkdir(join(root, '.aiwg'));
    tracker = await fakeTracker();
    vi.stubEnv('FIXTURE_4626_TOKEN', 'synthetic-title-warning-credential');
    await save({ issue_provider: 'gitea', issue_tracker: 'origin' });
    output = [];
    vi.spyOn(console, 'log').mockImplementation(message => { output.push(String(message)); });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (!String(input).startsWith(`${tracker.url}/`)) throw new Error('Unexpected network request');
      return fetch(input, init);
    });
    vi.mocked(readGitRemoteUrls).mockResolvedValue({});
  });

  afterEach(async () => {
    await tracker?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it.each(['plan', 'draft-plan', 'create', 'new'])('warns through %s and preserves the title', async operation => {
    const title = 'Capture .captures-<run> output';
    await run(operation, title);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(
      /Title warning \(Gitea\).*angle-bracket.*backticks.*\.captures-RUN/,
    ));
    if (operation === 'plan' || operation === 'draft-plan') {
      expect(result()).toMatchObject({ disposition: 'single', authorizationRequired: false });
      expect(result().segments[0].title).toBe(title);
      expect(tracker.calls).toEqual([]);
    } else {
      expect(result().status).toBe('created');
      expect(tracker.calls.filter(call => call.method === 'POST')).toMatchObject([{ body: { title } }]);
    }
  });

  it.each(['<run>', '<one> and <two>', '<tag attr="value">', '</tag>', '`<run>`', '<outer<inner>>', '< >'])(
    'warns once for angle-bracket title text: %s', async title => {
      await run('plan', title);
      expect(console.warn).toHaveBeenCalledTimes(1);
      expect(result().segments[0].title).toBe(title);
    },
  );

  it.each(['.captures-RUN', '.captures-`run`', 'x < y', 'x > y', '<>', '<run', 'run>', '&lt;run&gt;', '<run\nname>'])(
    'does not warn without a complete nonempty angle-bracket span: %s', async title => {
      await run('plan', title);
      expect(console.warn).not.toHaveBeenCalled();
    },
  );

  it.each(['github', 'gitlab', 'local'])('does not warn for configured %s issues', async provider => {
    await save({ issue_provider: provider, issue_tracker: 'origin' });
    await run('plan', 'Capture <run> output');
    expect(console.warn).not.toHaveBeenCalled();
    expect(tracker.calls).toEqual([]);
    if (provider === 'github') {
      await run('create', 'Capture <run> output');
      expect(result().status).toBe('created');
      expect(console.warn).not.toHaveBeenCalled();
    }
  });

  it('does not warn for an explicit local override or local tracker', async () => {
    await run('plan', 'Capture <run> output', ['--provider', 'local']);
    await save({ issue_provider: 'gitea', issue_tracker: 'local' });
    await run('plan', 'Capture <run> output');
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('does not warn for angle-bracket text confined to the body', async () => {
    await main(['plan', '--title', 'Capture naming', '--body', `${body}\nUse .captures-<run> in examples.`], root);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('uses the configured tracker remote rather than the primary or mirror', async () => {
    await save({ primary: 'origin', issue_tracker: 'internal' });
    vi.mocked(readGitRemoteUrls).mockResolvedValue({
      origin: 'git@github.com:acme/project.git', internal: 'https://gitea.example/acme/project.git',
    });
    await run('plan', 'Capture <run> output');
    expect(console.warn).toHaveBeenCalledTimes(1);
    vi.mocked(console.warn).mockClear();
    await save({ issue_tracker: 'origin' });
    await run('plan', 'Capture <run> output');
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('does not guess Gitea for an unknown or unconfigured tracker', async () => {
    await save({ issue_tracker: 'internal' });
    await run('plan', 'Capture <run> output');
    await rm(join(root, '.aiwg/aiwg.config'));
    await run('plan', 'Capture <run> output');
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('keeps the plan digest consistent through warned creation', async () => {
    const title = 'Capture <run> output';
    await run('plan', title);
    const reviewed = result();
    await run('create', title);
    expect(result().digest).toBe(reviewed.digest);
    expect(result().status).toBe('created');
  });
});
