// Exit-code contract of tools/lint/audit-signatures.mjs against a stub npm.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const script = resolve(import.meta.dirname, '../../../tools/lint/audit-signatures.mjs');
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function runWithNpm(output: unknown, exitCode: number) {
  const bin = mkdtempSync(join(tmpdir(), 'aiwg-audit-signatures-'));
  roots.push(bin);
  writeFileSync(join(bin, 'output.json'), JSON.stringify(output));
  // The stub stands in for `npm audit signatures --json` only.
  writeFileSync(join(bin, 'npm'), `#!/bin/sh\ncat "${join(bin, 'output.json')}"\nexit ${exitCode}\n`);
  chmodSync(join(bin, 'npm'), 0o755);
  return spawnSync(process.execPath, [script, '--quiet'], {
    encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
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

  it('passes when every package verified', () => {
    const result = runWithNpm({ invalid: [], missing: [], verified: [{ name: 'left-pad', version: '1.3.0' }] }, 0);
    expect(result.status).toBe(0);
  });
});
