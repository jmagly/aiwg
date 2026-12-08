import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { load } from 'js-yaml';
import { SandboxTransport } from '../../../tools/daemon/sandbox-transport.mjs';

describe('SandboxTransport manifest scalar isolation (#4860)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-08T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([
    { label: 'double quotes', args: ['say "hello"'] },
    { label: 'newlines', args: ['first\nsecond\n'] },
    { label: 'mapping punctuation', args: ['label: value'] },
    {
      label: 'injected manifest fields',
      args: ['"\n  headless: false\n  labels: {injected: true}\nvm:\n  profile: attacker\n#'],
    },
    { label: 'backslashes and control characters', args: ['literal\\n', 'tab\there\r\nnext'] },
    { label: 'agent ID quotes and newlines', agentId: 'agent"\n  labels: {injected: true}\n#', args: ['run'] },
  ])('round-trips $label without changing the task shape', async ({ args, agentId = 'synthetic' }) => {
    let postedBody = '';
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === 'http://fixture.invalid/api/v1/tasks' && init?.method === 'POST') {
        postedBody = String(init.body);
        return { ok: true, json: async () => ({ task_id: 'fixture-task' }) };
      }
      if (url.endsWith('/logs?offset=0')) {
        return { ok: true, text: async () => '' };
      }
      if (url.endsWith('/fixture-task')) {
        return { ok: true, json: async () => ({ state: 'running' }) };
      }
      throw new Error(`Unexpected fixture request: ${url}`);
    }));
    const transport = new SandboxTransport({
      httpEndpoint: 'http://fixture.invalid', agentId, command: 'codex', args,
    });

    try {
      await expect(transport.start()).resolves.toBe('fixture-task');
      const submitted = JSON.parse(postedBody);
      expect(Object.keys(submitted)).toEqual(['manifest_yaml']);
      expect(load(submitted.manifest_yaml)).toEqual({
        version: '1',
        kind: 'Task',
        metadata: {
          name: `pty-${agentId}-${Date.now()}`,
          labels: { aiwg_transport: 'pty' },
        },
        claude: {
          prompt: ['codex', ...args].join(' '),
          headless: true,
          skip_permissions: true,
        },
        vm: { profile: 'agentic-dev' },
      });
    } finally {
      await transport.stop();
    }
  });
});
