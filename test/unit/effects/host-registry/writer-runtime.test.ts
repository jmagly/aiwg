// Runtime selection probes follow launcher redirects and Node script resolution without execution.
import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { strictEnrollmentFixture } from '../../../fixtures/effects/strict-enrollment.js';
import { saveWriterConfig as save, writerRuntimeRoot as root } from '../../../fixtures/effects/writer-project.js';
import * as commands from '../../../../src/effects/host-registry/writer-commands.js';
import { writerInventory, writerInventoryOS } from '../../../../src/effects/host-registry/writer-inventory.js';
let h: Awaited<ReturnType<typeof strictEnrollmentFixture>>;
beforeEach(async () => { h = await strictEnrollmentFixture(); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg')); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); h.cleanup(); });
const inventory = () => writerInventory(h.registry.projects[0], ['cli']);
function otherRuntime() {
  const other = join(h.home, 'other-runtime');
  save(join(other, 'package.json'), { name: 'aiwg', version: '2025.1.0' });
  // Inspection must never execute this otherwise valid launcher.
  save(join(other, 'bin/aiwg.mjs'), "throw new Error('CONFIGURED_WRITER_EXECUTED');");
  return other;
}
it.each([false, true])('classifies Codex notify argv with AIWG=%s', async aiwg => {
  save(join(h.workspace, '.codex/config.toml'), `notify = ["node", "${aiwg ? join(root, 'bin/aiwg.mjs') : '/unrelated/notify.mjs'}", "notify"]\n`);
  expect((await inventory()).inventory).toHaveLength(aiwg ? 2 : 1);
});
it('ignores a disabled empty Codex notify argv', async () => {
  save(join(h.workspace, '.codex/config.toml'), 'notify = []\n');
  expect((await inventory()).inventory).toHaveLength(1);
});
it('uses the same development redirect as the CLI even through another installed launcher', async () => {
  const other = otherRuntime();
  save(join(h.home, '.config/aiwg/channel.json'), { devMode: true, edgePath: root });
  save(join(h.workspace, '.mcp.json'), { mcpServers: { aiwg: { command: 'node', args: [join(other, 'bin/aiwg.mjs'), 'mcp', 'serve'] } } });
  expect((await inventory()).inventory).toContainEqual(expect.objectContaining({ runtime: root, state: 'current', entry: `${h.workspace}/.mcp.json#mcpServers.aiwg` }));
});
it('resolves a bare Node script relative to cwd, independent of PATH command resolution', async () => {
  const other = otherRuntime(), bin = join(h.home, 'bin'); mkdirSync(bin);
  symlinkSync(join(root, 'bin/aiwg.mjs'), join(bin, 'aiwg'));
  symlinkSync(join(other, 'bin/aiwg.mjs'), join(h.workspace, 'aiwg'));
  save(join(h.workspace, '.mcp.json'), { mcpServers: { aiwg: { command: 'node', args: ['aiwg', 'mcp', 'serve'], env: { PATH: bin } } } });
  expect((await inventory()).inventory).toContainEqual(expect.objectContaining({ runtime: other, version: '2025.1.0', state: 'restart-needed' }));
});
it('requires restart when a launcher link was replaced after the process started', async () => {
  const bin = join(h.home, 'bin'); mkdirSync(bin);
  const started = Date.now(); await new Promise(resolve => setTimeout(resolve, 20));
  const launcher = join(bin, 'aiwg'); symlinkSync(join(root, 'bin/aiwg.mjs'), launcher);
  vi.spyOn(writerInventoryOS, 'pids').mockReturnValue(['42']);
  vi.spyOn(writerInventoryOS, 'owner').mockReturnValue(process.getuid!());
  vi.spyOn(writerInventoryOS, 'executable').mockReturnValue(process.execPath);
  vi.spyOn(writerInventoryOS, 'argv').mockReturnValue(['node', launcher, 'mcp', 'serve']);
  vi.spyOn(writerInventoryOS, 'cwd').mockReturnValue(h.workspace);
  vi.spyOn(writerInventoryOS, 'environment').mockReturnValue({});
  vi.spyOn(writerInventoryOS, 'started').mockReturnValue(started);
  expect((await inventory()).inventory).toContainEqual(expect.objectContaining({ pid: 42, state: 'restart-needed', reason: 'STRICT_WRITER_STARTED_BEFORE_INSTALL' }));
});
it('refuses unreadable same-UID cmdline even when the executable appears unrelated', async () => {
  vi.spyOn(writerInventoryOS, 'pids').mockReturnValue(['42']);
  vi.spyOn(writerInventoryOS, 'owner').mockReturnValue(process.getuid!());
  const executable = vi.spyOn(writerInventoryOS, 'executable').mockReturnValue('/usr/bin/bash');
  const argv = vi.spyOn(writerInventoryOS, 'argv').mockImplementation(() => { throw Object.assign(new Error('unreadable args'), { code: 'EACCES' }); });
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_PROCESS_INVENTORY_UNAVAILABLE: pid 42');
  expect(argv).toHaveBeenCalledOnce(); expect(executable).not.toHaveBeenCalled();
});
it('refuses an empty executable argv with its config path', async () => {
  const path = join(h.workspace, '.mcp.json');
  save(path, { mcpServers: { bad: { command: [''] } } });
  await expect(inventory()).rejects.toThrow(`STRICT_WRITER_COMMAND_UNPARSEABLE: ${path}`);
});
it('honors canonical normal mode over a stale legacy development pointer', async () => {
  const other = otherRuntime();
  save(join(h.home, '.config/aiwg/channel.json'), { devMode: true, edgePath: other });
  save(join(h.home, '.config/aiwg/installation.json'), { schemaVersion: 1, method: 'source', runMode: 'normal', root,
    channel: 'stable', updateStrategy: 'source-git', managerExecutable: null, edgePath: other });
  save(join(h.workspace, '.mcp.json'), { mcpServers: { aiwg: { command: 'node', args: [join(root, 'bin/aiwg.mjs'), 'mcp', 'serve'] } } });
  expect((await inventory()).inventory.every(row => row.state === 'current' && row.runtime === root)).toBe(true);
});
it('parses ordinary Node memory flags before classifying an unrelated script', async () => {
  save(join(h.workspace, '.mcp.json'), { mcpServers: { other: { command: 'node', args: ['--max-old-space-size=8192', '/unrelated/server.mjs'] } } });
  expect((await inventory()).inventory).toHaveLength(1);
});

it('refuses an unknown current runtime version without altering a package version file', async () => {
  const parse = commands.writerDocument;
  vi.spyOn(commands, 'writerDocument').mockImplementation((bytes, path) => path === join(root, 'package.json') ? { name: 'aiwg', version: 'unknown' } : parse(bytes, path));
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_VERSION_UNAVAILABLE');
});
