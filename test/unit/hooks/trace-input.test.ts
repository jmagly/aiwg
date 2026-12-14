// Exercise Claude Code wire names and the older trace input compatibility in standalone hooks.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'aiwg-trace-input-')); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

describe.each(['addons/aiwg-hooks', 'plugins/hooks'])('%s trace inputs', owner => {
  async function run(command: string, input: object, verbose = false) {
    const result = spawnSync(process.execPath, [path.resolve(`agentic/code/${owner}/hooks/aiwg-trace.cjs`), command], {
      cwd: root, input: JSON.stringify(input), encoding: 'utf8', timeout: 10000,
      env: { ...process.env, AIWG_TRACE_DIR: path.join(root, 'traces'), AIWG_TRACE_VERBOSE: String(verbose),
        AIWG_TRACE_FILE: 'test.jsonl' },
    });
    expect(result.error).toBeUndefined(); expect(result.status).toBe(0); expect(result.stdout).toBe('');
    return fs.readFile(path.join(root, 'traces/test.jsonl'), 'utf8').then(raw => raw.trim().split('\n').map(line => JSON.parse(line)))
      .catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  }
  it('reads documented tool names first and retains the existing raw-input verbose behavior', async () => {
    const events = await run('tool', { tool_name: 'Bash', tool_input: { command: 'git status' },
      tool: 'legacy', parameters: { ignored: true }, unrelated: 'not logged' }, true);
    expect(events[0]).toMatchObject({ type: 'tool_call', tool: 'Bash', parameters: { command: 'git status' } });
    expect(events[0]).not.toHaveProperty('unrelated');
  });
  it('falls back to old tool and parameters names', async () => {
    expect((await run('tool', { tool: 'Read', parameters: { file_path: 'README.md' } }, true))[0])
      .toMatchObject({ tool: 'Read', parameters: { file_path: 'README.md' } });
  });
  it('does not log tool input without verbose tracing', async () => {
    expect(await run('tool', { tool_name: 'Bash', tool_input: { command: 'private' } })).toEqual([]);
  });
  it('captures SubagentStart agent_id and agent_type without inventing optional metadata', async () => {
    const events = await run('start', { hook_event_name: 'SubagentStart', session_id: 'session',
      cwd: root, transcript_path: '/parent.jsonl', agent_id: 'agent1', agent_type: 'Explore', subagent_type: 'old' });
    expect(events[0]).toMatchObject({ type: 'agent_start', agent_id: 'agent1', subagent_type: 'Explore' });
    for (const field of ['model', 'tools', 'parent_id']) expect(events[0]).not.toHaveProperty(field);
  });
  it('captures SubagentStop agent type and transcript, omitting message and stop-control fields', async () => {
    const transcript = path.join(root, 'agent.jsonl');
    await fs.writeFile(transcript, '{"synthetic":"transcript"}\n');
    const events = await run('stop', { hook_event_name: 'SubagentStop', agent_id: 'agent1', agent_type: 'Explore',
      agent_transcript_path: transcript, stop_hook_active: true, last_assistant_message: 'private message' });
    expect(events[0]).toMatchObject({ type: 'agent_stop', agent_id: 'agent1', subagent_type: 'Explore', transcript_path: transcript });
    for (const field of ['outcome', 'duration_ms', 'last_assistant_message', 'stop_hook_active']) expect(events[0]).not.toHaveProperty(field);
    expect(await fs.readFile(path.join(root, 'traces/transcripts/agent1.json'), 'utf8')).toBe(await fs.readFile(transcript, 'utf8'));
  });
  it('retains legacy subagent metadata', async () => {
    expect((await run('stop', { agent_id: 'old', subagent_type: 'legacy', duration_ms: 12, outcome: 'success' }))[0])
      .toMatchObject({ subagent_type: 'legacy', duration_ms: 12, outcome: 'success' });
  });
});
