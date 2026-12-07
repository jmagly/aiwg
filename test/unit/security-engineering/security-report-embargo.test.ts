// security-report reads the embargo from either phrasing order (#2325, security-engineering audit).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';

const reportScript = resolve('agentic/code/frameworks/security-engineering/skills/security-report/scripts/report.mjs');
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));

function embargoDays(policy: string): number {
  const dir = mkdtempSync(join(tmpdir(), 'security-report-embargo-')); dirs.push(dir);
  writeFileSync(join(dir, 'SECURITY.md'), policy);
  const result = spawnSync(process.execPath, [reportScript, '--json'], { cwd: dir, encoding: 'utf8', timeout: 60_000, killSignal: 'SIGKILL' });
  expect(result.status, result.stderr).toBe(0);
  const parsed = JSON.parse(result.stdout);
  return Math.round((Date.parse(parsed.embargoEnds) - Date.now()) / 86_400_000);
}

describe('security-report embargo parsing', () => {
  it.each([
    ['Email psirt@example.org. Coordinated disclosure window is 14 days.', 14],
    ['Email psirt@example.org. Our embargo period: 30 calendar days.', 30],
    ['Email psirt@example.org. We follow a 45 day embargo.', 45],
    ['Email psirt@example.org. 60 days coordinated disclosure.', 60],
  ])('reads %j', (policy, days) => {
    expect(embargoDays(policy)).toBe(days);
  });

  it('falls back to 90 days when no window is stated', () => {
    expect(embargoDays('Email psirt@example.org.')).toBe(90);
  });
});
