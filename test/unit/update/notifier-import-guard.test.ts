// The notifier's background-child entry runs only when the module is the process entry point.
import { afterEach, expect, it, vi } from 'vitest';

const get = vi.fn(() => { throw new Error('unexpected update request'); });
vi.mock('https', () => ({ default: { get }, get }));

const argv = process.argv;
afterEach(() => { process.argv = argv; vi.resetModules(); get.mockClear(); });

it('does not start an update check when imported by a command that has its own --check flag', async () => {
  process.argv = [argv[0], argv[1], 'runtime-info', '--check', 'aiwg'];
  await import('../../../src/update/notifier.mjs');
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(get).not.toHaveBeenCalled();
});

it('still runs the background check when started directly, including through a symlinked path', async () => {
  const { mkdtempSync, symlinkSync, rmSync } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  const { join, resolve } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'notifier-entry-'));
  try {
    symlinkSync(resolve('src'), join(dir, 'src'));
    // A preload counts update requests without touching the network.
    const preload = join(dir, 'count.mjs');
    (await import('node:fs')).writeFileSync(preload,
      "import https from 'node:https'; https.get = () => { process.stdout.write('REQUEST\\n'); process.exit(0); };\n");
    const run = spawnSync(process.execPath, ['--import', preload, join(dir, 'src/update/notifier.mjs'), '--check', '--package-root', resolve('.')],
      { encoding: 'utf8', timeout: 20_000, env: { ...process.env, HOME: dir, XDG_CONFIG_HOME: join(dir, 'config') } });
    expect(run.stdout).toContain('REQUEST');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
