/**
 * `respect-repo-access-manifest` makes the manifest mandatory and default-deny,
 * but every verb was read-only: registering a repo meant hand-editing JSON, and
 * the rule's own recovery text had no supported way to be carried out.
 *
 * @issue #2531
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { repoAccessHandler } from '../../../../src/cli/handlers/repo-access.js';
import * as environment from '../../../../src/cli/env.js';
import * as prompts from '../../../../src/cli/prompt-utils.js';
import { readAiwgConfig } from '../../../../src/config/aiwg-config.js';
import type { HandlerContext } from '../../../../src/cli/handlers/types.js';

let root: string;

function ctx(args: string[]): HandlerContext {
  return { args, rawArgs: ['repo-access', ...args], cwd: root, frameworkRoot: root };
}

async function readConfig(): Promise<{ repos?: Array<{ name: string; path: string; allowed: string[] }> }> {
  return JSON.parse(await fs.readFile(path.join(root, '.aiwg', 'aiwg.config'), 'utf8'));
}

beforeEach(async () => {
  vi.spyOn(environment, 'isInteractive').mockReturnValue(true);
  vi.spyOn(prompts, 'createPromptInterface').mockReturnValue({ close() {} } as ReturnType<typeof prompts.createPromptInterface>);
  vi.spyOn(prompts, 'askConsent').mockResolvedValue({ kind: 'answered', value: true });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'aiwg-repo-access-'));
  await fs.mkdir(path.join(root, '.aiwg'), { recursive: true });
  await fs.writeFile(
    path.join(root, '.aiwg', 'aiwg.config'),
    JSON.stringify({
      version: '1', providers: ['claude'], installed: {}, scripts: {},
      workspace: { name: 'test', root: '.' },
    }),
    'utf8',
  );
});

afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }); });

describe('repo-access add (#2531, #4980)', () => {
  const add = ['add', '--path', './c', '--name', 'c', '--allow', 'read'];
  const file = () => path.join(root, '.aiwg/aiwg.config');

  it('refuses headless registration and digest replay without changing bytes', async () => {
    vi.mocked(environment.isInteractive).mockReturnValue(false);
    const before = await fs.readFile(file(), 'utf8');
    expect((await repoAccessHandler.execute(ctx(add))).exitCode).toBe(1);
    const review = JSON.parse(String(vi.mocked(console.log).mock.calls.at(-1)![0]));
    expect(review.plan.entry).toMatchObject({ name: 'c', allowed: ['read'] });
    expect(review.inputDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect((await repoAccessHandler.execute(ctx([...add, '--authorize', review.inputDigest]))).exitCode).toBe(1);
    expect((await repoAccessHandler.execute(ctx([...add, '--yes']))).exitCode).toBe(1);
    expect(await fs.readFile(file(), 'utf8')).toBe(before);
    expect(prompts.askConsent).not.toHaveBeenCalled();
  });

  it('previews without prompting or writing', async () => {
    const before = await fs.readFile(file(), 'utf8');
    expect((await repoAccessHandler.execute(ctx([...add, '--dry-run']))).exitCode).toBe(0);
    expect(await fs.readFile(file(), 'utf8')).toBe(before);
    expect(prompts.askConsent).not.toHaveBeenCalled();
  });

  it.each([{ kind: 'answered', value: false }, { kind: 'timeout' }, { kind: 'closed' }] as const)(
    'preserves bytes on consent outcome %j', async outcome => {
      vi.mocked(prompts.askConsent).mockResolvedValue(outcome);
      const before = await fs.readFile(file(), 'utf8');
      expect((await repoAccessHandler.execute(ctx(add))).exitCode).toBe(1);
      expect(await fs.readFile(file(), 'utf8')).toBe(before);
    });

  it('requires approval for widening and repointing but permits narrowing', async () => {
    expect((await repoAccessHandler.execute(ctx([...add.slice(0, -1), 'read,write,push,destructive']))).exitCode).toBe(0);
    vi.mocked(prompts.askConsent).mockClear();
    vi.mocked(environment.isInteractive).mockReturnValue(false);
    expect((await repoAccessHandler.execute(ctx(add))).exitCode).toBe(0);
    const before = await fs.readFile(file(), 'utf8');
    expect((await repoAccessHandler.execute(ctx([...add.slice(0, -1), 'read,push']))).exitCode).toBe(1);
    expect((await repoAccessHandler.execute(ctx(['add', '--path', './elsewhere', '--name', 'c', '--allow', 'read']))).exitCode).toBe(1);
    expect(await fs.readFile(file(), 'utf8')).toBe(before);
    expect(prompts.askConsent).not.toHaveBeenCalled();
  });

  it('creates a readable workspace block and records terminal approval in explain', async () => {
    await fs.writeFile(file(), JSON.stringify({ version: '1', providers: ['claude'], installed: {} }));
    expect((await repoAccessHandler.execute(ctx(add))).exitCode).toBe(0);
    const config = await readAiwgConfig(root);
    expect(config?.workspace).toEqual({ name: path.basename(root), root: '.' });
    expect(config?.repos?.[0].approval).toMatchObject({ method: 'terminal', actor: expect.any(String), inputDigest: expect.stringMatching(/^sha256:/) });
    expect((await repoAccessHandler.execute(ctx(['explain', '--path', './c']))).exitCode).toBe(0);
    expect(vi.mocked(console.log).mock.calls.flat().join('\n')).toContain('"method":"terminal"');
  });

  it('rejects a member back-reference and duplicate paths before consent, preserving bytes', async () => {
    await fs.writeFile(file(), JSON.stringify({ workspace: { member_of: '..' } }));
    const before = await fs.readFile(file(), 'utf8');
    expect((await repoAccessHandler.execute(ctx(add))).message).toContain('member back-references');
    expect(await fs.readFile(file(), 'utf8')).toBe(before);
    expect(prompts.askConsent).not.toHaveBeenCalled();
    await fs.writeFile(file(), JSON.stringify({ workspace: { name: 'test' }, repos: [{ name: 'other', path: './c', allowed: ['read'] }] }));
    const duplicateBefore = await fs.readFile(file(), 'utf8');
    expect((await repoAccessHandler.execute(ctx(add))).message).toContain('duplicate member path');
    expect(await fs.readFile(file(), 'utf8')).toBe(duplicateBefore);
  });

  it('rejects changes made during the consent prompt', async () => {
    const changed = JSON.stringify({ workspace: { name: 'changed' } });
    vi.mocked(prompts.askConsent).mockImplementation(async () => {
      await fs.writeFile(file(), changed);
      return { kind: 'answered', value: true };
    });
    expect((await repoAccessHandler.execute(ctx(add))).message).toContain('administrative-plan-stale');
    expect(await fs.readFile(file(), 'utf8')).toBe(changed);
  });

  it('registers the first repo with no manifest present', async () => {
    const result = await repoAccessHandler.execute(
      ctx(['add', '--path', './nested/child', '--name', 'child', '--allow', 'read,write']),
    );
    expect(result.exitCode).toBe(0);
    const config = await readConfig();
    expect(config.repos).toHaveLength(1);
    expect(config.repos?.[0]).toMatchObject({ name: 'child', path: './nested/child', allowed: ['read', 'write'] });
  });

  it('rejects an unknown action instead of writing it', async () => {
    const result = await repoAccessHandler.execute(
      ctx(['add', '--path', './child', '--name', 'child', '--allow', 'read,fly']),
    );
    expect(result.exitCode).toBe(2);
    expect(result.message).toContain('fly');
    expect((await readConfig()).repos).toBeUndefined();
  });

  it('updates an existing entry rather than duplicating it', async () => {
    await repoAccessHandler.execute(ctx(['add', '--path', './c', '--name', 'c', '--allow', 'read']));
    await repoAccessHandler.execute(ctx(['add', '--path', './c', '--name', 'c', '--allow', 'read,push']));
    const config = await readConfig();
    expect(config.repos).toHaveLength(1);
    expect(config.repos?.[0].allowed).toEqual(['read', 'push']);
  });

  it('requires --path, --name and --allow', async () => {
    expect((await repoAccessHandler.execute(ctx(['add', '--name', 'c', '--allow', 'read']))).exitCode).toBe(2);
    expect((await repoAccessHandler.execute(ctx(['add', '--path', './c', '--allow', 'read']))).exitCode).toBe(2);
    expect((await repoAccessHandler.execute(ctx(['add', '--path', './c', '--name', 'c']))).exitCode).toBe(2);
  });
});

describe('repo-access remove (#2531)', () => {
  it('drops the repos key when the last entry goes, keeping the config readable', async () => {
    await repoAccessHandler.execute(ctx(['add', '--path', './c', '--name', 'c', '--allow', 'read']));
    const result = await repoAccessHandler.execute(ctx(['remove', '--name', 'c']));
    expect(result.exitCode).toBe(0);
    // An empty array fails config validation; the key must be absent instead.
    expect((await readConfig()).repos).toBeUndefined();
  });

  it('reports a name that is not registered', async () => {
    const result = await repoAccessHandler.execute(ctx(['remove', '--name', 'absent']));
    expect(result.exitCode).toBe(1);
  });
});

describe('repo-access audit (#2531)', () => {
  it('reports git subdirectories that carry no manifest entry', async () => {
    await fs.mkdir(path.join(root, 'listed', '.git'), { recursive: true });
    await fs.mkdir(path.join(root, 'unlisted', '.git'), { recursive: true });
    await repoAccessHandler.execute(
      ctx(['add', '--path', './listed', '--name', 'listed', '--allow', 'read']),
    );

    const lines: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((v) => lines.push(String(v)));
    const result = await repoAccessHandler.execute(ctx(['audit']));
    spy.mockRestore();

    const output = lines.join('\n');
    expect(output).toContain('unlisted');
    expect(output).not.toMatch(/^\s+- listed$/m);
    // Non-zero so the audit can gate CI.
    expect(result.exitCode).toBe(1);
  });
});
