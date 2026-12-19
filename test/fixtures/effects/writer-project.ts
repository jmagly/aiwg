// Realistic public integration configuration points at one synthetic PATH-selected AIWG launcher.
import { copyFileSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { managedClaudeHooks } from '../../../src/extensions/claude-hooks-installer.js';
import { renderCodexHookToml } from '../../../src/smiths/hook-bridge/codex-translator.js';
export const writerRuntimeRoot = resolve(import.meta.dirname, '../../..');
export function saveWriterConfig(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 });
}
export function realisticWriterProject(home: string, workspace: string): string {
  const bin = join(home, 'bin'); mkdirSync(bin, { mode: 0o700 });
  symlinkSync(join(writerRuntimeRoot, 'bin/aiwg.mjs'), join(bin, 'aiwg'));
  const env = { PATH: `${bin}:/usr/bin:/bin` };
  const source = join(writerRuntimeRoot, 'agentic/code/addons/aiwg-hooks/hooks');
  let codexCommand = '';
  for (const base of [home, workspace]) {
    const files = readdirSync(source).filter(file => base === workspace || file !== 'aiwg-authorization.cjs');
    mkdirSync(join(base, '.claude/hooks'), { recursive: true });
    for (const file of files) copyFileSync(join(source, file), join(base, '.claude/hooks', file));
    const hooks: Record<string, unknown[]> = {};
    for (const hook of managedClaudeHooks(files, base, source, base === home ? 'user' : 'project')) {
      (hooks[hook.event] ??= []).push({ hooks: [{ type: 'command', command: hook.command, env }] });
      codexCommand = hook.command;
    }
    saveWriterConfig(join(base, '.claude/settings.json'), { hooks });
  }
  saveWriterConfig(join(workspace, '.mcp.json'), { mcpServers: { unrelated: { command: 'node', args: ['/unrelated/server.mjs'] },
    aiwg: { command: 'aiwg', args: ['mcp', 'serve'], env } } });
  saveWriterConfig(join(workspace, '.codex/config.toml'), `[mcp_servers.other]\ncommand = "other-server"\n[mcp_servers.aiwg]\ncommand = "node"\nargs = ["${writerRuntimeRoot}/bin/aiwg.mjs", "mcp", "serve"]\n`);
  saveWriterConfig(join(home, '.codex/config.toml'), renderCodexHookToml({ id: 'aiwg-trace', description: 'Synthetic generated hook', command: codexCommand, events: ['SubagentStop'] }));
  saveWriterConfig(join(home, '.config/aiwg/worker-installations.json'), { version: 1, registrations: [{ cli: 'codex', installation: { runtimeFiles: ['/unrelated/codex'] } }] });
  saveWriterConfig(join(home, '.config/aiwg/aiwg.config'), { parallelism: { worker_dispatch: true, clis: { codex: { executable: '/unrelated/codex' } } } });
  return bin;
}
