// Real subprocess outcomes, fake CLI only: preserve diagnostics and bound retries.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkCodexWorkerSandbox } from '../../../tools/cli/codex-worker-sandbox-probe.mjs';
import { writeExecutable } from '../../helpers/write-executable.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
// Scenarios that end on their own get a deadline far above fake-CLI startup on a loaded CI shard (#5070);
// only the timeout scenarios use a short deadline, still well above Node startup.
const SETTLES_MS = 120_000, TIMEOUT_MS = 5_000;
async function fixture(scenario: string, timeoutMs = SETTLES_MS) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'aiwg-codex-sandbox-probe-')); roots.push(cwd);
  const executable = path.join(cwd, 'codex');
  await writeExecutable(executable, `#!${process.execPath}\n${await readFile('test/fixtures/providers/codex/sandbox-probe.mjs', 'utf8')}`);
  const counter = path.join(cwd, 'attempts');
  const environment = { PROBE_SCENARIO: scenario, PROBE_COUNTER: counter, API_KEY: 'unlabelled-synthetic-secret' };
  return { run: () => checkCodexWorkerSandbox({ executable, cwd, environment, timeoutMs }),
    attempts: async () => (await readFile(counter, 'utf8')).trim().split('\n').length };
}

describe('Codex sandbox probe diagnostics (#4868)', () => {
  it('surfaces capped, redacted stderr and exit code without retrying refusals', async () => {
    const f = await fixture('refusal');
    const error = await f.run().catch((error: Error) => error);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain('exit code=23, signal=null, killed=false');
    expect(error.message).toContain('bwrap: loopback: Operation not permitted');
    expect(error.message).not.toMatch(/synthetic-token|synthetic-bearer|unlabelled-synthetic-secret/);
    expect(error.message.length).toBeLessThan(4600);
    expect(await f.attempts()).toBe(1);
  }, 180_000);
  it('names a terminating signal without treating it as a timeout or retrying', async () => {
    const f = await fixture('signal');
    await expect(f.run()).rejects.toThrow('exit code=null, signal="SIGTERM", killed=false');
    expect(await f.attempts()).toBe(1);
  }, 180_000);
  it('reports a timeout distinctly and stops after one retry', async () => {
    const f = await fixture('timeout', TIMEOUT_MS);
    await expect(f.run()).rejects.toThrow(/timed out after 5000 ms per attempt \(2 attempts\).*signal="SIGKILL".*waiting for sandbox/);
    expect(await f.attempts()).toBe(2);
  }, 30_000);
  it('passes when the single timeout retry succeeds', async () => {
    const f = await fixture('retry', TIMEOUT_MS);
    await expect(f.run()).resolves.toMatchObject({ status: 'passed' });
    expect(await f.attempts()).toBe(2);
  }, 30_000);
  it('does not retry output overflow', async () => {
    const f = await fixture('overflow');
    await expect(f.run()).rejects.toThrow('ERR_CHILD_PROCESS_STDIO_MAXBUFFER');
    expect(await f.attempts()).toBe(1);
  }, 180_000);
});
