// Exit-code contract of tools/lint/audit-signatures.mjs against a stub npm.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const script = resolve(import.meta.dirname, '../../../tools/lint/audit-signatures.mjs');
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function runWithNpm(output: unknown, exitCode: number, waivers: Record<string, string>[] = [], quiet = true) {
  const bin = mkdtempSync(join(tmpdir(), 'aiwg-audit-signatures-'));
  roots.push(bin);
  writeFileSync(join(bin, 'output.json'), JSON.stringify(output));
  const waiversPath = join(bin, 'waivers.json');
  writeFileSync(waiversPath, JSON.stringify({ waivers }));
  // The stub stands in for `npm audit signatures --json` only.
  writeFileSync(join(bin, 'npm'), `#!/bin/sh\ncat "${join(bin, 'output.json')}"\nexit ${exitCode}\n`);
  chmodSync(join(bin, 'npm'), 0o755);
  return spawnSync(process.execPath, [script, '--waivers', waiversPath, ...(quiet ? ['--quiet'] : [])], {
    encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL',
    env: { ...process.env, HOME: bin, PATH: `${bin}:${process.env.PATH}`, npm_config_offline: 'true' },
  });
}

describe.skipIf(process.platform === 'win32')('npm audit signatures gate', () => {
  it('fails closed when npm reports an error instead of signature results', () => {
    const result = runWithNpm({ error: { code: 'EOFFLINE', summary: 'request to the registry failed: offline mode' } }, 1);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('did not verify any signatures (EOFFLINE)');
  });

  it('fails closed when npm exits nonzero without listing any signature problem', () => {
    const result = runWithNpm({ invalid: [], missing: [] }, 1);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('did not verify any signatures (exit 1)');
  });

  it('reports an invalid signature as a policy violation', () => {
    const result = runWithNpm({ invalid: [{ name: 'left-pad', version: '1.3.0' }], missing: [] }, 1);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('[invalid] left-pad@1.3.0');
  });

  it('never waives an invalid signature even with an active matching waiver', () => {
    const pkg = { name: 'left-pad', version: '1.3.0' };
    const result = runWithNpm({ invalid: [pkg], missing: [] }, 1, [{ ...pkg, expires: '9999-12-31' }]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('[invalid] left-pad@1.3.0');
  });

  it('allows an active matching waiver for a missing signature', () => {
    const pkg = { name: 'left-pad', version: '1.3.0' };
    const result = runWithNpm({ invalid: [], missing: [pkg] }, 1, [{ ...pkg, expires: '9999-12-31' }]);
    expect(result.status).toBe(0);
  });

  it('passes when every package verified', () => {
    const result = runWithNpm({ invalid: [], missing: [], verified: [{ name: 'left-pad', version: '1.3.0' }] }, 0);
    expect(result.status).toBe(0);
  });
});

describe('npm audit signatures output validation (#4859)', () => {
  it.each([
    { output: {}, fields: ['invalid', 'missing'] },
    { output: { invalid: [] }, fields: ['missing'] },
    { output: { missing: [] }, fields: ['invalid'] },
    { output: { invalid: {}, missing: [] }, fields: ['invalid'] },
    { output: { invalid: [], missing: null }, fields: ['missing'] },
    { output: { invalid: null, missing: 'bad' }, fields: ['invalid', 'missing'] },
    { output: null, fields: ['invalid', 'missing'] },
    { output: [], fields: ['invalid', 'missing'] },
  ])('rejects malformed signature results: $output', ({ output, fields }) => {
    const result = runWithNpm(output, 0, [], false);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Unrecognized `npm audit signatures --json` output');
    expect(result.stderr).toContain(`required array fields missing or invalid: ${fields.join(', ')}`);
    expect(result.stdout).not.toContain('passed');
  });

  it('accepts both empty result arrays without optional count fields', () => {
    const result = runWithNpm({ invalid: [], missing: [] }, 0, [], false);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('npm audit signatures passed');
    expect(result.stderr).toBe('');
  });

  it('preserves npm error diagnostics even when results are absent at status zero', () => {
    const result = runWithNpm({ error: { code: 'EOFFLINE', summary: 'offline mode' } }, 0);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('did not verify any signatures (EOFFLINE)');
    expect(result.stderr).toContain('offline mode');
  });

  const pkg = { name: 'signature-fixture', version: '1.0.0' };
  const activeWaiver = { ...pkg, expires: '9999-12-31' };

  it('still rejects missing signatures without an active waiver', () => {
    const result = runWithNpm({ invalid: [], missing: [pkg] }, 1);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('[missing] signature-fixture@1.0.0');
  });

  it('still accepts missing signatures covered by an active waiver', () => {
    const result = runWithNpm({ invalid: [], missing: [pkg] }, 1, [activeWaiver]);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });

  it('still rejects invalid signatures even with an active waiver', () => {
    const result = runWithNpm({ invalid: [pkg], missing: [] }, 1, [activeWaiver]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('[invalid] signature-fixture@1.0.0');
  });

  it('still rejects expired waivers with valid empty result arrays', () => {
    const result = runWithNpm({ invalid: [], missing: [] }, 0, [{ ...pkg, expires: '2000-01-01' }]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('[expired-waiver] signature-fixture@1.0.0');
  });
});
