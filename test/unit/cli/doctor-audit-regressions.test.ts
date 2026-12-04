/** Behavioral controls for the copied check predicates in doctor.test.ts (#2322). */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { doctorAuditFixture } from '../../helpers/doctor-audit-fixture.js';

const version = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).version;

describe('doctor audit: production check behavior', () => {
  let fixture: ReturnType<typeof doctorAuditFixture>;
  beforeEach(() => { fixture = doctorAuditFixture(); });
  afterEach(() => { fixture.cleanup(); });

  it('reports missing installation as an error at the overridden root', async () => {
    const missing = join(fixture.root, 'missing-install');
    const result = await fixture.run({ AIWG_ROOT: missing });
    expect(result.stdout).toContain(`✗ AIWG Installation: AIWG not found at ${missing}. Run: npm install -g aiwg`);
    expect(result.exitCode).toBe(1);
  }, 60_000);

  it('accepts an existing installation override and reports its actual path', async () => {
    const result = await fixture.run({ AIWG_ROOT: fixture.root });
    expect(result.stdout).toContain(`✓ AIWG Installation: Found at ${fixture.root}`);
  }, 60_000);

  it.each(['stable', 'next', 'nightly', 'edge'])('renders the actual %s channel label', async channel => {
    fixture.channel(channel);
    const result = await fixture.run();
    const line = result.stdout.split('\n').find(value => value.includes('AIWG Version:'));
    expect(line?.trim()).toBe(`✓ AIWG Version: ${version}${channel === 'stable' ? '' : ` [${channel}]`}`);
  }, 60_000);

  it.each([true, false])('reports project directory presence=%s with the correct severity', async present => {
    if (present) fixture.write('.aiwg/aiwg.config', JSON.stringify({ providers: [], installed: {}, scripts: {} }));
    const result = await fixture.run();
    expect(result.stdout).toContain(present
      ? '✓ Project .aiwg/: Found in current directory'
      : '○ Project .aiwg/: No .aiwg/ in current directory (not an AIWG project)');
  }, 60_000);

  it('counts only deployed agent files at the requested provider path', async () => {
    for (const name of ['foo.md', 'bar.md', 'baz.md', 'not-agent.txt', 'nested/ignored.md']) {
      fixture.write(`.factory/droids/${name}`, 'fixture\n');
    }
    fixture.write('.claude/agents/other.md', 'other provider\n');
    const result = await fixture.run({}, ['--provider', 'factory']);
    expect(result.stdout).toContain('✓ Factory Agents: 3 agents deployed (.factory/droids/)');
    expect(result.stdout).not.toContain('Claude Code Agents:');
  }, 60_000);

  it('reports missing agents as informational', async () => {
    const result = await fixture.run({}, ['--provider', 'claude']);
    expect(result.stdout).toContain('○ Claude Code Agents: No agents deployed');
  }, 60_000);

  it.each(['explicit', 'parent', 'missing'])('checks actual runtime ignore coverage: %s', async mode => {
    const patterns = ['.aiwg/working/', '.aiwg/backups/', '.aiwg/.index/', '.aiwg/ralph/',
      '.aiwg/ralph-external/', '.aiwg/security-engineering/reviews/disclosures/'];
    fixture.write('.gitignore', mode === 'parent' ? '.aiwg/\n' : mode === 'explicit' ? patterns.join('\n') : '');
    const result = await fixture.run();
    if (mode === 'missing') {
      const line = result.stdout.split('\n').find(value => value.includes('.gitignore:'));
      expect(line).toContain('⚠ .gitignore: Missing AIWG runtime patterns:');
      for (const pattern of patterns) expect(line).toContain(pattern);
      expect(line).toContain('aiwg config gitignore --fix');
    } else {
      expect(result.stdout).toContain('✓ .gitignore: AIWG runtime paths covered');
    }
  }, 60_000);

  it('returns a failing process status when the report contains diagnostic errors', async () => {
    const result = await fixture.run({ AIWG_ROOT: join(fixture.root, 'missing-install') });
    expect(result.stdout).toContain('✗ AIWG Installation:');
    expect(result.stdout).toMatch(/FAIL [1-9]\d* error\(s\)/);
    expect(result.exitCode).toBe(1);
  }, 60_000);
});
