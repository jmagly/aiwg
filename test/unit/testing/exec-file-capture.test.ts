// Pin subprocess diagnostics and deadlines when capture uses temporary files.
import { describe, expect, it } from 'vitest';
import { spawnFileWithCapture } from '../../helpers/exec-file-capture.js';

describe('spawnFileWithCapture', () => {
  it('keeps stdout, stderr and a nonzero exit status separate', () => {
    const result = spawnFileWithCapture(process.execPath, ['-e',
      "process.stdout.write('migration output'); process.stderr.write('operator warning'); process.exitCode = 9;",
    ], { encoding: 'utf8', timeout: 5_000 });
    expect(result.status).toBe(9);
    expect(result.stdout).toBe('migration output');
    expect(result.stderr).toBe('operator warning');
    expect(result.error).toBeUndefined();
  });

  it('preserves successful child status and output', () => {
    const result = spawnFileWithCapture(process.execPath, ['-e', "console.log('Migrated');"],
      { encoding: 'utf8', timeout: 5_000 });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('Migrated\n');
    expect(result.stderr).toBe('');
    expect(result.error).toBeUndefined();
  });

  it('surfaces a timed out child without treating it as a successful exit', () => {
    const result = spawnFileWithCapture(process.execPath, ['-e', 'setInterval(() => {}, 1000)'],
      { encoding: 'utf8', timeout: 100 });
    expect(result.status).toBeNull();
    expect(result.error).toHaveProperty('code', 'ETIMEDOUT');
  });
});
