import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { boundedVersionProbe } from '../../../src/models/worker-installation.mjs';

const banner = '1.0.0';
const maxBytes = 256;

// Use valid version text in every byte-limit case: an invalid banner would
// reject qualification even if the probe silently accepted unlimited output.
function probe(stdout: string, stderr = '') {
  const script = 'const [out, err] = JSON.parse(process.argv[1]);'
    + 'process.stdout.write(out); process.stderr.write(err);';
  return boundedVersionProbe(process.execPath, ['-e', script, JSON.stringify([stdout, stderr])],
    {}, tmpdir(), 10_000, maxBytes);
}

describe('installed worker version probe byte bounds', () => {
  it('accepts exactly the combined byte ceiling and retains the version banner', async () => {
    await expect(probe(banner, 'x'.repeat(maxBytes - Buffer.byteLength(banner))))
      .resolves.toEqual({ rawBanner: banner, version: banner });
  });

  it.each([
    ['stdout', `${banner}${' '.repeat(maxBytes - banner.length + 1)}`, ''],
    ['stderr', banner, 'x'.repeat(maxBytes + 1)],
    ['combined streams', banner, 'x'.repeat(maxBytes - banner.length + 1)],
    ['multibyte stderr', banner, 'é'.repeat(126)],
  ])('rejects excess %s bytes even when the version matches', async (_name, stdout, stderr) => {
    expect(stdout.trim()).toBe(banner);
    expect(Buffer.byteLength(stdout) + Buffer.byteLength(stderr)).toBeGreaterThan(maxBytes);
    await expect(probe(stdout, stderr)).rejects.toThrow('Bounded version probe failed');
  });
});
