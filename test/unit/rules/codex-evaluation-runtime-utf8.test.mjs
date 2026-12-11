import { childTempEnv } from '../../helpers/child-temp-env.mjs';
// runCodex must decode each stream across chunk boundaries (#2325, audit batch 54).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCodex } from '../../../tools/rules/codex-evaluation-runtime.mjs';

const roots = [];
afterEach(() => roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true })));

/** A local fake CLI that writes `text` to one stream, split inside its first multibyte character. */
function splitWriter(text, stream) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-utf8-')); roots.push(root);
  const bytes = Buffer.from(text);
  const split = bytes.findIndex(byte => byte >= 0x80) + 1;
  const launcher = path.join(root, 'launcher');
  fs.writeFileSync(launcher, `#!${process.execPath}
const bytes = Buffer.from(${JSON.stringify(bytes.toString('base64'))}, 'base64');
process.${stream}.write(bytes.subarray(0, ${split}));
setTimeout(() => process.${stream}.end(bytes.subarray(${split})), 100);
`, { mode: 0o700 });
  return { root, launcher };
}

describe.skipIf(process.platform === 'win32')('runCodex UTF-8 decoding', () => {
  it.each([
    ['stdout', '{"reason":"café"}'],
    ['stderr', 'warning: naïve — 日本語'],
  ])('keeps a multibyte character split across %s chunks', async (stream, text) => {
    const { root, launcher } = splitWriter(text, stream);
    const result = await runCodex(launcher, [], 'long', {
      cwd: root, env: { ...childTempEnv(), PATH: '/bin', HOME: root }, input: '', timeout: 5_000, maxBuffer: 8192,
    });
    expect(result.status).toBe(0);
    expect(result[stream]).toBe(text);
    expect(result[stream === 'stdout' ? 'stderr' : 'stdout']).toBe('');
  });

  it('still counts bytes, not characters, against maxBuffer', async () => {
    const text = 'é'.repeat(20); // 40 bytes, 20 characters
    const { root, launcher } = splitWriter(text, 'stdout');
    await expect(runCodex(launcher, [], 'long', {
      cwd: root, env: { ...childTempEnv(), PATH: '/bin', HOME: root }, input: '', timeout: 5_000, maxBuffer: 30,
    })).rejects.toThrow(/exceeded the limit/);
  });
});
