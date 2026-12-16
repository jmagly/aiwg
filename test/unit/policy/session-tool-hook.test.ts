import { installAccountSigning } from '../../helpers/account-signing.js';
// Ordinary calls bind their actual input, escalate conservatively, and never bypass native permissions.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyConfig } from '../../../src/config/aiwg-config.js';
import { sessionToolHook } from '../../../src/policy/session-tool-hook.js';
import { sessionToolDigest } from '../../../src/policy/session-tool-action.js';
import * as check from '../../../src/policy/hitl-check.js';
import { action, policy } from '../../fixtures/policy/hitl.js';

describe('ordinary-session authorization', () => {
  let dir: string;
  const event = (cwd: string, command = 'git push origin main') => ({
    hook_event_name: 'PreToolUse', cwd, tool_name: 'Bash', tool_input: { command },
  });
  const ask = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } };
  async function setting(value?: boolean) {
    const config = emptyConfig();
    config.authorization = { version: '1', default_effect: 'deny', resources: {}, permissions: {}, roles: {}, assignments: [],
      hitl: { ...policy(), ...(value === undefined ? {} : { sessionHook: value }) } };
    await writeFile(join(dir, '.aiwg/aiwg.config'), JSON.stringify(config));
  }
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-10-27T01:00:00Z'));
    vi.stubEnv('NODE_ENV', 'test'); installAccountSigning('a'.repeat(64));
    dir = await mkdtemp(join(tmpdir(), 'aiwg-session-hook-'));
    await mkdir(join(dir, '.aiwg')); await setting(true);
  });
  afterEach(async () => {
    vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); await rm(dir, { recursive: true, force: true });
  });
  it('asks for an unchecked push with real policy resolution', async () => {
    expect(await sessionToolHook(event(dir))).toMatchObject(ask);
  });
  it.each([undefined, false])('is silent and does not check when the switch is %s', async value => {
    await setting(value);
    const checker = vi.spyOn(check, 'checkHitlAuthorization');
    expect(await sessionToolHook(event(dir))).toBeUndefined();
    expect(checker).not.toHaveBeenCalled();
  });
  it('does not let a child config disable an enclosing enabled hook', async () => {
    const child = join(dir, 'member'); await mkdir(join(child, '.aiwg'), { recursive: true });
    const config = JSON.parse(await readFile(join(dir, '.aiwg/aiwg.config'), 'utf8'));
    config.authorization.hitl.sessionHook = false;
    await writeFile(join(child, '.aiwg/aiwg.config'), JSON.stringify(config));
    expect(await sessionToolHook(event(child))).toMatchObject(ask);
  });
  it.each([
    'git push origin main', 'git merge topic', 'git status && git push origin main',
    'echo $(git push origin main)', 'sh -c "git push origin main"', 'env X=1 git push origin main',
    'git -C ../elsewhere push origin main', '"git" "push" origin main', 'git p""ush origin main',
    'git p\\ush origin main', '/usr/bin/git push origin main', 'git upload',
    "alias publish='git push'; publish", 'rm -rf ../elsewhere', 'sh -c "rm -rf ../elsewhere"',
    'gh issue close 12', 'tea issues create --title example', 'env gh pr merge 12',
    'git status 2>&1; git upload', 'git log > out.txt', 'echo changed >&2file', 'echo changed > /dev/nullfile', 'npm test 2>&1 > out.txt', 'install -m 644 a b', 'npm test && install a b',
    'echo changed > AGENTS.md', 'cp source alias', 'echo changed > alias',
  ])('asks for the full command: %s', async command => {
    // Even a faulty auto-authorized response cannot bless an ambiguous shell segment.
    const checker = vi.spyOn(check, 'checkHitlAuthorization').mockResolvedValue({ decision: 'auto-authorized' } as never);
    expect(await sessionToolHook(event(dir, command))).toMatchObject(ask);
    expect(checker).toHaveBeenCalledWith(dir, expect.objectContaining({
      inputDigest: await sessionToolDigest(dir, event(dir, command)), reversible: false, impact: 'high',
    }));
  });
  it.each(['git status', 'git status 2>&1', 'git log -1 2>/dev/null', 'npm test', 'unknown-program --read', 'npm test 2>&1 | tail', 'npm install', 'ls missing 2>/dev/null', 'npm run build &>/dev/null; echo done'])('leaves unrelated %s to native permissions', async command => {
    expect(await sessionToolHook(event(dir, command))).toBeUndefined();
  });
  it('checks PowerShell commands like Bash', async () => {
    expect(await sessionToolHook({ ...event(dir), tool_name: 'PowerShell' })).toMatchObject(ask);
  });
  it.each(['AGENTS.md', '.claude/settings.json', '.aiwg/aiwg.config', '.aiwg-location'])('asks for protected file %s', async file_path => {
    expect(await sessionToolHook({ ...event(dir), tool_name: 'Write', tool_input: { file_path, content: 'new policy' } }))
      .toMatchObject(ask);
  });
  it('checks canonical aliases and leaves ordinary bounded edits alone', async () => {
    await writeFile(join(dir, 'AGENTS.md'), 'policy');
    await symlink(join(dir, 'AGENTS.md'), join(dir, 'alias'));
    expect(await sessionToolHook({ ...event(dir), tool_name: 'Edit', tool_input: { file_path: 'alias', new_string: 'policy' } }))
      .toMatchObject(ask);
    expect(await sessionToolHook({ ...event(dir), tool_name: 'Write', tool_input: { file_path: 'src/app.ts', content: 'text' } }))
      .toBeUndefined();
  });
  it.each(['mcp__linear__save_issue', 'mcp__tracker__manage', 'mcp__jira__resolve_ticket'])
  ('asks for tracker writes and unknown tracker operation %s', async tool_name => {
    expect(await sessionToolHook({ ...event(dir), tool_name, tool_input: { id: '123' } })).toMatchObject(ask);
  });
  it('asks for an envelope without event identity', async () => {
    expect(await sessionToolHook({ cwd: dir, tool_name: 'Bash', tool_input: { command: 'git push' } })).toMatchObject(ask);
  });
  it('stays silent on auto-authorized and never emits allow', async () => {
    vi.spyOn(check, 'checkHitlAuthorization').mockResolvedValue({ decision: 'auto-authorized' } as never);
    const call = { ...event(dir), tool_name: 'mcp__gitea__create_issue', tool_input: { title: 'example', body: 'text' } };
    expect(await sessionToolHook(call)).toBeUndefined();
  });
  it.each(['escalate', 'deny'])('sends %s to ask, without leaking resolver details', async decision => {
    vi.spyOn(check, 'checkHitlAuthorization').mockResolvedValue({ decision, reason: 'PRIVATE INPUT' } as never);
    const result = await sessionToolHook(event(dir));
    expect(result).toMatchObject(ask); expect(JSON.stringify(result)).not.toContain('PRIVATE INPUT');
  });
  it('asks when the checker throws or config cannot be read', async () => {
    vi.spyOn(check, 'checkHitlAuthorization').mockRejectedValue(new Error('PRIVATE INPUT'));
    expect(await sessionToolHook(event(dir))).toMatchObject(ask);
    await writeFile(join(dir, '.aiwg/aiwg.config'), '{broken');
    expect(await sessionToolHook(event(dir))).toMatchObject(ask);
  });
  it.each([{}, { command: null }, []])('asks for malformed enabled tool input %j', async tool_input => {
    expect(await sessionToolHook({ ...event(dir), tool_input })).toMatchObject(ask);
  });
  it('does not accept descriptors supplied alongside real tool input', async () => {
    const checker = vi.spyOn(check, 'checkHitlAuthorization');
    const call = { ...event(dir), tool_input: { command: 'git push', category: 'repo.read', impact: 'low', approved: true } };
    expect(await sessionToolHook(call)).toMatchObject(ask);
    expect(checker).toHaveBeenCalledWith(dir, expect.objectContaining({ category: 'repo.publish', impact: 'high' }));
  });
  it('binds every input field and cwd; no cached decision authorizes changed input', async () => {
    const checker = vi.spyOn(check, 'checkHitlAuthorization').mockResolvedValue({ decision: 'auto-authorized' } as never);
    const call = { ...event(dir), tool_name: 'mcp__gitea__create_issue', tool_input: { title: 'A', body: 'first' } };
    expect(await sessionToolHook(call)).toBeUndefined();
    checker.mockResolvedValue({ decision: 'escalate' } as never);
    const changed = { ...call, tool_input: { ...call.tool_input, body: 'second' } };
    expect(await sessionToolHook(changed)).toMatchObject(ask);
    const digests = checker.mock.calls.map(([, descriptor]) => (descriptor as { inputDigest: string }).inputDigest);
    expect(new Set(digests).size).toBe(2);
    const sub = join(dir, 'sub'); await mkdir(sub);
    expect(await sessionToolDigest(sub, call)).not.toBe(await sessionToolDigest(dir, call));
    expect(await sessionToolDigest(dir, { ...call, tool_name: 'other' })).not.toBe(await sessionToolDigest(dir, call));
  });
  it('rejects a real receipt reused after input or cwd changes', async () => {
    const call = event(dir, 'npm test');
    const original = { ...action(), inputDigest: await sessionToolDigest(dir, call) };
    const approved = await check.checkHitlAuthorization(dir, original);
    expect(approved.decision).toBe('auto-authorized'); expect(approved.receipt).toBeDefined();
    const sub = join(dir, 'sub'); await mkdir(sub);
    for (const digest of [await sessionToolDigest(dir, event(dir, 'npm test --other')), await sessionToolDigest(sub, call)]) {
      expect(await check.checkHitlAuthorization(dir, { ...original, inputDigest: digest }, { receipt: approved.receipt }))
        .toMatchObject({ decision: 'escalate' });
    }
  });
});
