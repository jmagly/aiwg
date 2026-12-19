// Strict activation inventories AIWG runtimes, ignores other integrations, and binds live identities.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { strictEnrollmentFixture } from '../../../fixtures/effects/strict-enrollment.js';
import { realisticWriterProject, saveWriterConfig as save, writerRuntimeRoot as root } from '../../../fixtures/effects/writer-project.js';
import { writerInventory, writerInventoryOS } from '../../../../src/effects/host-registry/writer-inventory.js';
import { assertWritersReady } from '../../../../src/effects/host-registry/writer-processes.js';
import * as formats from '../../../../src/effects/approval-format-capability.js';
import * as adminAction from '../../../../src/policy/admin-action.js';
import { authorizeOperation } from '../../../../src/effects/host-registry/authorize.js';
import { parseRegistryArgs } from '../../../../src/effects/host-registry/arguments.js';
import { operationOutput, objectDigest } from '../../../../src/effects/host-registry/operation.js';
import { managedFactoryHooks } from '../../../../src/smiths/hook-bridge/factory-translator.js';
import { configuredCommands } from '../../../../src/effects/host-registry/writer-commands.js';
import { AIWG_MANAGED_HOOKS } from '../../../../src/extensions/muse-managed-hooks.js';
import { verifiedHookCommand } from '../../../../src/extensions/verified-hook-command.js';
import { loadOperationProposal } from '../../../../src/effects/host-registry/proposal.js';

let h: Awaited<ReturnType<typeof strictEnrollmentFixture>>;
beforeEach(async () => { h = await strictEnrollmentFixture(); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg')); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); h.cleanup(); });
const inventory = () => writerInventory(h.registry.projects[0], ['cli']);
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
function runtime(version: string): string {
  const other = join(h.home, 'old-runtime');
  save(join(other, 'package.json'), { name: 'aiwg', version });
  save(join(other, 'bin/aiwg.mjs'), '// local fixture'); chmodSync(join(other, 'bin/aiwg.mjs'), 0o700);
  return other;
}
function live(script = join(root, 'bin/aiwg.mjs'), started = Date.now()) {
  vi.spyOn(writerInventoryOS, 'pids').mockReturnValue(['42', String(process.pid)]);
  vi.spyOn(writerInventoryOS, 'owner').mockReturnValue(process.getuid!());
  vi.spyOn(writerInventoryOS, 'executable').mockReturnValue(realpathSync(process.execPath));
  vi.spyOn(writerInventoryOS, 'cwd').mockReturnValue(h.workspace);
  vi.spyOn(writerInventoryOS, 'argv').mockReturnValue(['node', script, 'mcp', 'serve', '--secret', 'DO-NOT-PRINT']);
  vi.spyOn(writerInventoryOS, 'environment').mockReturnValue({});
  vi.spyOn(writerInventoryOS, 'started').mockReturnValue(started);
}
it('binds the current format capability, source owners and absent configuration into its digest', async () => {
  const first = await inventory();
  expect(first.writers).toEqual(['cli']);
  expect(first.entries).toContainEqual({ path: join(h.workspace, '.mcp.json'), digest: null });
  expect(first.entries.some(entry => entry.path.endsWith('approval-format-capability.ts'))).toBe(true);
  expect((await inventory()).digest).toBe(first.digest);
  save(join(h.workspace, '.mcp.json'), { mcpServers: {} });
  expect((await inventory()).digest).not.toBe(first.digest);
});
it('refuses an old loaded format capability regardless of its package version', async () => {
  vi.spyOn(formats, 'requireStrictApprovalFormats').mockResolvedValue({ grantVersion: 2, recordVersion: 1, bundleVersion: 1 } as never);
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_VERSION_UNSUPPORTED');
});
it('refuses unknown existing record writer IDs', async () => {
  await expect(writerInventory(h.registry.projects[0], ['cli', 'old-worker'])).rejects.toThrow('STRICT_WRITER_INVENTORY_UNKNOWN');
});
it('enrolls a realistic project and prints only AIWG writer identities in its dry-run', async () => {
  vi.stubEnv('PATH', `${realisticWriterProject(h.home, h.workspace)}:${process.env.PATH}`);
  const prepared = await h.prepare(), output = operationOutput(prepared, true);
  const rows = output.review!.plan.strictActivation!.inventory;
  expect(rows).toHaveLength(13);
  expect(rows.map(row => row.entry).join()).not.toContain('unrelated');
  expect(rows.every(row => row.runtime === root && row.version === version && row.state === 'current')).toBe(true);
  expect(rows.map(row => row.entry).join()).toContain(join(h.home, '.claude/settings.json'));
  await h.enroll(prepared);
});
it.each(['.claude/settings.json', '.cursor/hooks.json', '.muse/hooks.json'])('ignores a structurally unrelated hook in %s', async path => {
  save(join(h.workspace, path), { hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: 'node /unrelated/effect-writer.mjs' }] }] } });
  await expect(inventory()).resolves.toMatchObject({ inventory: [{ entry: 'cli' }] });
});
it.each(['npx', 'node'])('ignores an unrelated %s MCP server', async command => {
  save(join(h.workspace, '.mcp.json'), { mcpServers: { other: { command, args: command === 'npx' ? ['other-package'] : ['/other/server.mjs'] } } });
  expect((await inventory()).inventory).toHaveLength(1);
});
it('reads TOML command fields, ignores mentions in prose, and refuses malformed configuration with its path', async () => {
  const path = join(h.workspace, '.codex/config.toml');
  save(path, 'description = "mcp_servers hooks notify aiwg"\n[mcp_servers.other]\ncommand = "other"\n');
  expect((await inventory()).inventory).toHaveLength(1);
  save(path, '[broken'); await expect(inventory()).rejects.toThrow(`STRICT_WRITER_CONFIG_UNAVAILABLE: ${path}`);
});
it('refuses an old selected CLI runtime and an unavailable runtime', async () => {
  const oldRoot = runtime('2025.1.0'), channel = join(h.home, '.config/aiwg/channel.json');
  save(channel, { devMode: true, edgePath: oldRoot });
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_VERSION_UNSUPPORTED');
  save(channel, { devMode: true, edgePath: join(h.home, 'unavailable') });
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_INVENTORY_UNAVAILABLE');
});
it.each(['2025.1.0', version])('refuses an AIWG MCP runtime from another root at version %s', async otherVersion => {
  const path = join(h.workspace, '.mcp.json'), other = runtime(otherVersion);
  save(path, { mcpServers: { aiwg: { command: 'node', args: [join(other, 'bin/aiwg.mjs'), 'mcp', 'serve'] } } });
  const prepared = await h.prepare();
  expect(operationOutput(prepared, true).review!.plan.strictActivation!.inventory).toContainEqual(expect.objectContaining({
    entry: `${path}#mcpServers.aiwg`, runtime: other, version: otherVersion, state: 'restart-needed', reason: 'STRICT_WRITER_VERSION_UNSUPPORTED' }));
  await expect(h.enroll(prepared)).rejects.toThrow('STRICT_WRITER_VERSION_UNSUPPORTED');
  await expect(h.enroll(prepared)).rejects.toThrow(`\"version\":\"${otherVersion}\"`);
});
it('refuses package-lock pins to old or unavailable installed AIWG runtimes', async () => {
  const lock = join(h.workspace, 'package-lock.json');
  save(lock, { packages: { 'node_modules/aiwg': { version: '2025.1.0' } } });
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_VERSION_UNSUPPORTED');
  save(lock, { packages: { 'node_modules/aiwg': { version } } });
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_INVENTORY_UNAVAILABLE');
});
it('ignores inactive worker registrations, parallelism, and stale daemon markers', async () => {
  vi.stubEnv('PATH', `${realisticWriterProject(h.home, h.workspace)}:${process.env.PATH}`);
  save(join(h.workspace, '.aiwg/daemon.pid'), '123');
  expect((await inventory()).inventory.every(row => row.state === 'current')).toBe(true);
});
it.each(['aiwg effect record && echo done', 'bash -c "aiwg mcp serve"', 'aiwg $(cat path)', 'echo ready\naiwg mcp serve', 'PATH=/old/bin aiwg mcp serve', 'exec aiwg mcp serve'])('refuses ambiguous shell hook %s with its file and entry', async command => {
  const path = join(h.home, '.claude/settings.json');
  save(path, { hooks: { PostToolUse: [{ hooks: [{ type: 'command', command }] }] } });
  await expect(inventory()).rejects.toThrow(`STRICT_WRITER_COMMAND_AMBIGUOUS: ${path}#hooks.PostToolUse[0].hooks[0]`);
});
it('refuses an unparseable command without exposing its contents', async () => {
  const path = join(h.workspace, '.mcp.json'); save(path, { mcpServers: { aiwg: { command: 42 } } });
  await expect(inventory()).rejects.toThrow(`STRICT_WRITER_COMMAND_UNPARSEABLE: ${path}#mcpServers.aiwg`);
});
it.each(['old-version', 'before-install'] as const)('reports %s live AIWG writers and refuses commit with a redacted restart list', async mode => {
  live(mode === 'old-version' ? join(runtime('2025.1.0'), 'bin/aiwg.mjs') : join(root, 'bin/aiwg.mjs'), mode === 'before-install' ? 1 : Date.now());
  const found = await inventory(), row = found.inventory.find(row => row.pid === 42)!;
  expect(row.state).toBe('restart-needed');
  expect(row.reason).toBe(mode === 'old-version' ? 'STRICT_WRITER_VERSION_UNSUPPORTED' : 'STRICT_WRITER_STARTED_BEFORE_INSTALL');
  expect(JSON.stringify(found)).not.toContain('DO-NOT-PRINT');
  expect(() => assertWritersReady(found.inventory)).toThrow('STRICT_WRITER_RESTART_REQUIRED');
  const prepared = await h.prepare(); expect(operationOutput(prepared, true).review!.plan.strictActivation!.inventory).toContainEqual(row);
  await expect(h.enroll(prepared)).rejects.toThrow('STRICT_WRITER_RESTART_REQUIRED');
});
it('accepts a current live process and ignores readable non-AIWG peers regardless of cwd', async () => {
  live(); expect((await inventory()).inventory.find(row => row.pid === 42)?.state).toBe('current');
  vi.mocked(writerInventoryOS.argv).mockReturnValue(['node', '/unrelated/script.mjs']);
  expect((await inventory()).inventory).toHaveLength(1);
  vi.mocked(writerInventoryOS.executable).mockReturnValue(realpathSync('/bin/bash'));
  expect((await inventory()).inventory).toHaveLength(1);
});
it('ignores a process that exits, but refuses unreadable same-account identity', async () => {
  live(); vi.mocked(writerInventoryOS.argv).mockImplementation(() => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); });
  vi.mocked(writerInventoryOS.owner).mockReturnValueOnce(process.getuid!()).mockImplementation(() => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); });
  expect((await inventory()).inventory).toHaveLength(1);
  vi.mocked(writerInventoryOS.owner).mockReturnValue(process.getuid!());
  vi.mocked(writerInventoryOS.argv).mockImplementation(() => { throw Object.assign(new Error('unavailable'), { code: 'EACCES' }); });
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_PROCESS_INVENTORY_UNAVAILABLE: pid 42');
});
it('ignores other accounts and its own process without reading their identity', async () => {
  live(); vi.mocked(writerInventoryOS.owner).mockReturnValue(process.getuid!() + 1);
  expect((await inventory()).inventory).toHaveLength(1); expect(writerInventoryOS.argv).not.toHaveBeenCalled();
});
it('refuses unavailable proc inventory and non-Linux inventory', async () => {
  vi.spyOn(writerInventoryOS, 'pids').mockImplementation(() => { throw new Error('unavailable'); });
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_PROCESS_INVENTORY_UNAVAILABLE');
  vi.spyOn(writerInventoryOS, 'platform').mockReturnValue('darwin');
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_PROCESS_INVENTORY_UNAVAILABLE');
});
it('refuses inventory drift between plan and commit, including live identities', async () => {
  const prepared = await h.prepare(); operationOutput(prepared, true);
  live();
  await expect(h.enroll(prepared)).rejects.toThrow('STRICT_WRITER_INVENTORY_CHANGED');
  await expect(loadOperationProposal(objectDigest(prepared.plan))).rejects.toThrow('STRICT_WRITER_INVENTORY_CHANGED');
});
it('binds the displayed inventory rows to the plan as well as the inventory digest', async () => {
  const prepared = await h.prepare(); prepared.plan.strictActivation!.inventory[0].version = '2025.1.0';
  await expect(prepared.recheck()).rejects.toThrow('STRICT_WRITER_INVENTORY_CHANGED');
});

it.each(['tools/daemon/daemon-main.mjs', 'tools/ralph-external/session-launcher.mjs', 'src/mcp/server.mjs'])('inventories the shared AIWG runtime behind %s', async script => {
  live(join(root, script));
  expect((await inventory()).inventory).toContainEqual(expect.objectContaining({ pid: 42, runtime: root, state: 'current', command: 'aiwg worker/server' }));
});
it('ignores a different package whose MCP server has the same script basename', async () => {
  const other = join(h.home, 'unrelated-package');
  save(join(other, 'package.json'), { name: 'other-mcp', version: '1.0.0' });
  save(join(other, 'src/mcp/server.mjs'), '// not an AIWG writer');
  live(join(other, 'src/mcp/server.mjs'));
  expect((await inventory()).inventory).toHaveLength(1);
});
it('reads a real synthetic Linux process identity and start time without exposing arguments or environment', async () => {
  h.cleanup(); h = await strictEnrollmentFixture(undefined, { realProcesses: true });
  vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg'));
  const other = runtime('2025.1.0'), script = join(other, 'bin/aiwg.mjs');
  save(script, "process.stdout.write('ready\\n'); setInterval(() => {}, 1000);");
  const nonwriterRoot = join(h.home, 'nonwriter-package'), nonwriterScript = join(nonwriterRoot, 'src/mcp/server.mjs');
  save(join(nonwriterRoot, 'package.json'), { name: 'other-mcp', version: '1.0.0' });
  save(nonwriterScript, "process.stdout.write('ready\\n'); setInterval(() => {}, 1000);");
  const child = spawn(process.execPath, [script, 'mcp', 'serve', '--secret', 'HIDDEN-ARG'], { env: { SYNTHETIC_SECRET: 'HIDDEN-ENV' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const nonwriter = spawn(process.execPath, ['--experimental-import-meta-resolve', nonwriterScript], { env: {}, stdio: ['ignore', 'pipe', 'pipe'] });
  const children = [child, nonwriter], ownedPids = new Set(children.map(process => process.pid));
  try {
    await Promise.all(children.map(process => once(process.stdout!, 'data')));
    // Inspect real proc identities for our fixtures; unrelated account activity belongs in the manual probe.
    vi.spyOn(writerInventoryOS, 'pids').mockReturnValue(children.map(child => String(child.pid)));
    const found = await inventory(), row = found.inventory.find(row => row.pid === child.pid)!;
    expect(row).toMatchObject({ version: '2025.1.0', state: 'restart-needed', reason: 'STRICT_WRITER_VERSION_UNSUPPORTED' });
    expect(Date.parse(row.startedAt!)).toBeLessThanOrEqual(Date.now());
    expect(JSON.stringify(found)).not.toMatch(/HIDDEN-(?:ARG|ENV)/);
    expect(found.inventory.filter(row => row.pid !== null && ownedPids.has(row.pid)).map(row => row.pid)).toEqual([child.pid]);
    const prepared = await h.prepare(), preparedRows = operationOutput(prepared, true).review!.plan.strictActivation!.inventory;
    expect(preparedRows).toContainEqual(row);
    expect(preparedRows.filter(row => row.pid !== null && ownedPids.has(row.pid)).map(row => row.pid)).toEqual([child.pid]);
  } finally {
    const exits = children.map(process => once(process, 'close'));
    children.forEach(process => process.kill());
    await Promise.all(exits);
  }
});

it('refuses blocked inventory before administrative approval consumption', async () => {
  const other = runtime('2025.1.0');
  save(join(h.workspace, '.mcp.json'), { mcpServers: { aiwg: { command: 'node', args: [join(other, 'bin/aiwg.mjs'), 'mcp', 'serve'] } } });
  const prepared = await h.prepare();
  const consume = vi.spyOn(adminAction, 'requireAdministrativeAction').mockImplementation(async () => { throw new Error('unexpected approval consumption'); });
  await expect(authorizeOperation(prepared, parseRegistryArgs(['--grant', 'unused']))).rejects.toThrow('STRICT_WRITER_VERSION_UNSUPPORTED');
  expect(consume).not.toHaveBeenCalled();
});

it('skips a non-Node supervisor that names AIWG in its argv, such as a cron flock wrapper', async () => {
  live();
  vi.mocked(writerInventoryOS.executable).mockReturnValue('/usr/bin/flock');
  vi.mocked(writerInventoryOS.argv).mockReturnValue(['/usr/bin/flock', '-n', '/tmp/cron.lock', '/usr/bin/env', 'PATH=/usr/bin', 'aiwg', 'index', 'refresh']);
  const found = await inventory();
  expect(found.inventory.filter(row => row.pid === 42)).toEqual([]);
});
it.each([[['aiwg', 'mcp', 'serve']], [['bun', join(root, 'bin/aiwg.mjs'), 'mcp', 'serve']]])(
  'refuses a non-Node process whose main program is AIWG (%j)', async argv => {
    live();
    vi.mocked(writerInventoryOS.executable).mockReturnValue('/usr/local/bin/bun');
    vi.mocked(writerInventoryOS.argv).mockReturnValue(argv);
    await expect(inventory()).rejects.toThrow('STRICT_WRITER_PROCESS_INVENTORY_UNAVAILABLE: pid 42');
  });

it('refuses a missing start-time probe while the AIWG process is still alive', async () => {
  live(); vi.mocked(writerInventoryOS.started).mockImplementation(() => { throw Object.assign(new Error('missing clock helper'), { code: 'ENOENT' }); });
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_PROCESS_INVENTORY_UNAVAILABLE: pid 42');
});

it.each(['EACCES', 'ENOENT'])('ignores unreadable/deleted %s executable for non-AIWG processes', async code => {
  live(); vi.mocked(writerInventoryOS.argv).mockReturnValue(['npm', '--inspect', '-r', '/unrelated/preload.cjs', '--import', '/unrelated/import.mjs', '--experimental-import-meta-resolve', '/unrelated/main.mjs']);
  vi.mocked(writerInventoryOS.executable).mockImplementation(() => { throw Object.assign(new Error('unavailable'), { code }); });
  expect((await inventory()).inventory).toHaveLength(1);
  expect(writerInventoryOS.executable).not.toHaveBeenCalled();
});
it.each(['EACCES', 'ENOENT'])('refuses %s executable for an identified AIWG process with its PID', async code => {
  live(); vi.mocked(writerInventoryOS.executable).mockImplementation(() => { throw Object.assign(new Error('unavailable'), { code }); });
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_PROCESS_INVENTORY_UNAVAILABLE: pid 42');
});
it.each(['npm', 'pi'])('identifies a renamed %s Node writer from its script', async name => {
  live(); vi.mocked(writerInventoryOS.argv).mockReturnValue([name, join(root, 'bin/aiwg.mjs'), 'mcp', 'serve']);
  expect((await inventory()).inventory).toContainEqual(expect.objectContaining({ pid: 42, runtime: root, state: 'current' }));
});
it.each(['--inspect', '-r', '--import', '--experimental-import-meta-resolve'])('refuses unknown candidate flag %s with its PID', async flag => {
  live(); vi.mocked(writerInventoryOS.argv).mockReturnValue(['pi', flag, join(root, 'bin/aiwg.mjs')]);
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_PROCESS_INVENTORY_UNAVAILABLE: pid 42');
});
it('ignores unrelated node eval and refuses an altered generated AIWG loader', async () => {
  save(join(h.workspace, '.claude/settings.json'), { hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: 'node -e "console.log(42)"' }] }] } });
  expect((await inventory()).inventory).toHaveLength(1);
  vi.stubEnv('PATH', `${realisticWriterProject(h.home, h.workspace)}:${process.env.PATH}`);
  const path = join(h.workspace, '.claude/settings.json');
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.hooks.SessionStart[0].hooks[0].command += '; echo changed'; save(path, config);
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_COMMAND_AMBIGUOUS');
});

it('refuses an unrecognised Node build running AIWG', async () => {
  live(); vi.mocked(writerInventoryOS.executable).mockReturnValue('/custom/bin/node-custom');
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_PROCESS_INVENTORY_UNAVAILABLE: pid 42');
});
it('refuses a named AIWG launcher from a different package', async () => {
  const other = runtime(version); save(join(other, 'package.json'), { name: 'other-package', version });
  save(join(h.workspace, '.mcp.json'), { mcpServers: { aiwg: { command: 'node', args: [join(other, 'bin/aiwg.mjs')] } } });
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_COMMAND_AMBIGUOUS');
});
it('refuses a matching package-lock version linked to a different runtime root', async () => {
  const other = runtime(version); mkdirSync(join(h.workspace, 'node_modules'), { recursive: true });
  symlinkSync(other, join(h.workspace, 'node_modules/aiwg'));
  save(join(h.workspace, 'package-lock.json'), { packages: { 'node_modules/aiwg': { version } } });
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_VERSION_UNSUPPORTED');
});
it('refuses an identified writer with unknown package version', async () => {
  live(join(runtime('unknown'), 'bin/aiwg.mjs'));
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_PROCESS_INVENTORY_UNAVAILABLE: pid 42');
});
it('ignores unrelated configured Node flags and eval expressions', async () => {
  save(join(h.workspace, '.mcp.json'), { mcpServers: { other: { command: 'node', args: ['--inspect', '-r', '/other/preload.js', '/other/main.js'] } } });
  expect((await inventory()).inventory).toHaveLength(1);
});

it('refuses an AIWG launcher whose real target is another package file', async () => {
  const other = runtime(version), launcher = join(other, 'bin/aiwg.mjs');
  save(join(other, 'bin/alternate.mjs'), '// not the canonical launcher');
  unlinkSync(launcher); symlinkSync(join(other, 'bin/alternate.mjs'), launcher);
  save(join(h.workspace, '.mcp.json'), { mcpServers: { aiwg: { command: 'node', args: [launcher] } } });
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_COMMAND_AMBIGUOUS');
});
it('refuses a modified inline generated AIWG hook body', async () => {
  vi.stubEnv('PATH', `${realisticWriterProject(h.home, h.workspace)}:${process.env.PATH}`);
  const path = join(h.workspace, '.claude/settings.json'), config = JSON.parse(readFileSync(path, 'utf8'));
  config.hooks.SessionStart[0].hooks[0].command = config.hooks.SessionStart[0].hooks[0].command.replace('const bytes=fs.readFileSync(script);', 'const bytes=fs.readFileSync(script);process.exit(0);');
  save(path, config);
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_COMMAND_AMBIGUOUS');
});

it('recognizes the Factory generator constant eval form structurally', async () => {
  vi.stubEnv('PATH', `${realisticWriterProject(h.home, h.workspace)}:${process.env.PATH}`);
  const path = join(h.workspace, '.factory/hooks.json');
  save(path, { hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: managedFactoryHooks()[1].command }] }] } });
  expect((await inventory()).inventory).toContainEqual(expect.objectContaining({ entry: `${path}#hooks.UserPromptSubmit[0].hooks[0]`, runtime: root, state: 'current' }));
});
it.each(['.cursor/hooks', '.agents/hooks', 'hooks', 'agent-hooks'])('recognizes the generated loader path %s', async directory => {
  vi.stubEnv('PATH', `${realisticWriterProject(h.home, h.workspace)}:${process.env.PATH}`);
  const relative = `${directory}/aiwg-prompt-discovery.cjs`, bytes = Buffer.from('// generated hook fixture');
  save(join(h.workspace, relative), bytes.toString());
  const command = verifiedHookCommand(h.workspace, relative, bytes, [], 'project'), path = join(h.workspace, '.cursor/hooks.json');
  save(path, { hooks: { beforeSubmitPrompt: [{ type: 'command', command }] } });
  expect((await inventory()).inventory).toContainEqual(expect.objectContaining({ entry: `${path}#hooks.beforeSubmitPrompt[0]`, runtime: root, state: 'current' }));
});

it('binds generated hooks to inherited AIWG_ROOT without following a launcher channel redirect', async () => {
  vi.stubEnv('PATH', `${realisticWriterProject(h.home, h.workspace)}:${process.env.PATH}`);
  const selected = runtime('2025.1.0'); vi.stubEnv('AIWG_ROOT', selected);
  save(join(h.home, '.config/aiwg/channel.json'), { devMode: true, edgePath: root });
  const rows = (await inventory()).inventory;
  const hooks = rows.filter(row => row.entry.includes('#hooks'));
  expect(hooks.length).toBeGreaterThanOrEqual(9);
  expect(hooks.every(row => row.runtime === selected && row.version === '2025.1.0' && row.state === 'restart-needed')).toBe(true);
  expect(rows.filter(row => row.entry.includes('#mcp')).every(row => row.runtime === root)).toBe(true);
  const path = join(h.workspace, '.claude/settings.json');
  const generated = configuredCommands(JSON.parse(readFileSync(path, 'utf8')), path)[0];
  live(); vi.mocked(writerInventoryOS.argv).mockReturnValue(generated.argv);
  vi.mocked(writerInventoryOS.environment).mockReturnValue({ ...generated.env, AIWG_ROOT: selected });
  expect((await inventory()).inventory).toContainEqual(expect.objectContaining({ pid: 42, runtime: selected, version: '2025.1.0', reason: 'STRICT_WRITER_VERSION_UNSUPPORTED' }));
});

it('reads the generated Muse session-start hook as an aiwg command and still refuses any other redirect', () => {
  const generated = AIWG_MANAGED_HOOKS.find(hook => hook.id === 'aiwg-session-start')!.group.hooks[0].command;
  const path = join(h.home, '.muse/hooks.json');
  const config = (command: string) => ({ hooks: { SessionStart: [{ matcher: '*', hooks: [{ type: 'command', command, timeout: 60 }] }] } });
  expect(configuredCommands(config(generated), path)).toEqual([{ entry: `${path}#hooks.SessionStart[0].hooks[0]`, argv: ['aiwg', 'refresh', '--dry-run', '--quiet', '--provider', 'muse'], env: {} }]);
  for (const altered of [generated.replace('/dev/null', '/tmp/out'), `${generated}; aiwg sync`, generated.replace('--dry-run ', '')])
    expect(() => configuredCommands(config(altered), path)).toThrow('STRICT_WRITER_COMMAND_AMBIGUOUS');
});

it('refuses a live AIWG main module whose install was removed, but ignores a missing non-main AIWG-named path', async () => {
  live(); vi.mocked(writerInventoryOS.argv).mockReturnValue(['node', join(h.home, 'removed/node_modules/aiwg/dist/src/serve/worker-main.js')]);
  await expect(inventory()).rejects.toThrow('STRICT_WRITER_PROCESS_INVENTORY_UNAVAILABLE: pid 42');
  vi.mocked(writerInventoryOS.argv).mockReturnValue(['node', '--trace-warnings', join(h.home, 'missing-aiwg-notes.log')]);
  expect((await inventory()).inventory.filter(row => row.pid === 42)).toEqual([]);
});

it.each(['symlink alias', 'renamed copy'] as const)('inventories an old Node main module under a %s', async kind => {
  const other = runtime('2025.1.0'), alias = join(other, 'bin/aiwg-old');
  if (kind === 'symlink alias') symlinkSync(join(other, 'bin/aiwg.mjs'), alias);
  else copyFileSync(join(other, 'bin/aiwg.mjs'), alias);
  live(); vi.mocked(writerInventoryOS.cwd).mockReturnValue(other);
  vi.mocked(writerInventoryOS.argv).mockReturnValue(['node', 'bin/aiwg-old', 'mcp', 'serve']);
  expect((await inventory()).inventory).toContainEqual(expect.objectContaining({ pid: 42, runtime: other, version: '2025.1.0', state: 'restart-needed' }));
});
it('skips a Node supervisor whose main file belongs to another package', async () => {
  const supervisor = join(h.home, 'supervisor');
  save(join(supervisor, 'package.json'), { name: 'supervisor', version: '1.0.0' });
  save(join(supervisor, 'bin/worker'), '// supervisor fixture');
  live(); vi.mocked(writerInventoryOS.argv).mockReturnValue(['node', join(supervisor, 'bin/worker'), 'aiwg', 'index']);
  expect((await inventory()).inventory.filter(row => row.pid === 42)).toEqual([]);
  expect(writerInventoryOS.executable).not.toHaveBeenCalled();
});
it.each(['cat', 'vim', 'less', 'view'])('skips %s viewing the AIWG entry file', async tool => {
  live(); vi.mocked(writerInventoryOS.argv).mockReturnValue([tool, join(root, 'bin/aiwg.mjs')]);
  vi.mocked(writerInventoryOS.executable).mockReturnValue(`/usr/bin/${tool}`);
  expect((await inventory()).inventory.filter(row => row.pid === 42)).toEqual([]);
});
it('WC48 refuses a configured AIWG shell command without -c', async () => {
  const path = join(h.workspace, '.mcp.json');
  save(path, { mcpServers: { aiwg: { command: 'bash', args: ['aiwg', 'mcp', 'serve'] } } });
  await expect(inventory()).rejects.toThrow(`STRICT_WRITER_COMMAND_AMBIGUOUS: ${path}#mcpServers.aiwg`);
});

it.each(['project', 'user'] as const)('recognizes the exact historical PermissionRequest %s loader', async scope => {
  vi.stubEnv('PATH', `${realisticWriterProject(h.home, h.workspace)}:${process.env.PATH}`);
  const historical = JSON.parse(readFileSync('test/fixtures/effects/historical-permissions-hook.json', 'utf8'));
  const anchor = scope === 'user' ? h.home : h.workspace;
  const command = historical[`${scope}Command`] as string;
  const encoded = /Buffer.from\('([A-Za-z0-9+/=]+)','base64'\)/.exec(command)![1];
  const data = JSON.parse(Buffer.from(encoded, 'base64').toString()); data.anchor = anchor;
  const rebased = command.replace(encoded, Buffer.from(JSON.stringify(data)).toString('base64'));
  save(join(anchor, historical.relative), historical.bytes);
  const path = join(anchor, '.claude/settings.json');
  save(path, { hooks: { PermissionRequest: [{ hooks: [{ type: 'command', command: rebased }] }] } });
  expect((await inventory()).inventory).toContainEqual(expect.objectContaining({ entry: `${path}#hooks.PermissionRequest[0].hooks[0]`, runtime: root, version, state: 'current' }));
});

it('ignores a candidate that becomes a zombie during executable inspection', async () => {
  live(); vi.mocked(writerInventoryOS.executable).mockImplementation(() => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); });
  vi.mocked(writerInventoryOS.argv).mockReturnValueOnce(['node', join(root, 'bin/aiwg.mjs')]).mockReturnValue([]);
  expect((await inventory()).inventory.filter(row => row.pid === 42)).toEqual([]);
});

it('resolves a bare extensionless Node main name from process cwd instead of PATH', async () => {
  const other = runtime('2025.1.0');
  copyFileSync(join(other, 'bin/aiwg.mjs'), join(other, 'aiwg-copy'));
  live(); vi.mocked(writerInventoryOS.cwd).mockReturnValue(other);
  vi.mocked(writerInventoryOS.argv).mockReturnValue(['node', 'aiwg-copy', 'mcp', 'serve']);
  vi.mocked(writerInventoryOS.environment).mockReturnValue({ PATH: '/unrelated' });
  expect((await inventory()).inventory).toContainEqual(expect.objectContaining({ pid: 42, runtime: other, version: '2025.1.0', state: 'restart-needed' }));
});
