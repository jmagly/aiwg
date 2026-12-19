// Extract executable argv from provider command fields without evaluating shell syntax.
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { verifiedWriterHook } from './writer-hooks.js';
import { AIWG_MANAGED_HOOKS } from '../../extensions/muse-managed-hooks.js';
import type { Capture } from './writer-runtime.js';
import { getStaticTOMLValue, parseTOML } from 'toml-eslint-parser';
export type WriterCommand = { entry: string; argv: string[]; env: Record<string, string>; cwd?: string };
const fail = (reason: string, entry: string): never => { throw new Error(`${reason}: ${entry}`); };
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export function writerDocument(bytes: Buffer, path: string): Record<string, unknown> {
  try {
    const value = path.endsWith('.toml') ? getStaticTOMLValue(parseTOML(bytes.toString('utf8'))) : JSON.parse(bytes.toString('utf8'));
    if (!object(value)) return fail('STRICT_WRITER_CONFIG_UNAVAILABLE', path);
    return value;
  } catch { return fail('STRICT_WRITER_CONFIG_UNAVAILABLE', path); }
}
function words(text: string, entry: string): string[] {
  // Only a simple command is decidable without executing a shell. Quoting is literal, expansion is refused.
  const result: string[] = []; let word = '', quote = '', started = false;
  for (const ch of text) {
    if (quote) {
      if (ch === quote) quote = '';
      else { if (quote === '"' && /[$`\\]/.test(ch)) fail('STRICT_WRITER_COMMAND_AMBIGUOUS', entry); word += ch; }
    } else if (ch === '"' || ch === "'") { quote = ch; started = true; }
    else if (ch === '\n' || ch === '\r') fail('STRICT_WRITER_COMMAND_AMBIGUOUS', entry);
    else if (/\s/.test(ch)) { if (started) { result.push(word); word = ''; started = false; } }
    else { if (/[|&;<>($`\\*?{}~]/.test(ch)) fail('STRICT_WRITER_COMMAND_AMBIGUOUS', entry); word += ch; started = true; }
  }
  if (quote) fail('STRICT_WRITER_COMMAND_AMBIGUOUS', entry);
  if (started) result.push(word);
  if (!result.length || !result[0]) fail('STRICT_WRITER_COMMAND_UNPARSEABLE', entry);
  return result;
}
function argv(value: unknown, entry: string, shell: boolean): string[] {
  if (Array.isArray(value) && value.length && value[0] !== '' && value.every(v => typeof v === 'string' && !v.includes('\0'))) return [...value] as string[];
  if (typeof value === 'string' && value && !value.includes('\0')) return shell ? words(value, entry) : [value];
  return fail('STRICT_WRITER_COMMAND_UNPARSEABLE', entry);
}
export function aiwgCommand(args: string[], entry: string, capture?: Capture, cwd = () => process.cwd()): { script: string; launcher: boolean; hook?: true } | null {
  const bin = basename(args[0]);
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(args[0])) return fail('STRICT_WRITER_COMMAND_AMBIGUOUS', entry);
  if (['exec', 'command', 'builtin', 'nice', 'timeout', 'nohup'].includes(bin)) {
    return fail('STRICT_WRITER_COMMAND_AMBIGUOUS', entry);
  }
  if (['npx', 'npm', 'pnpm', 'yarn', 'bunx'].includes(bin)) {
    if (!args.slice(1).some(arg => /^(?:aiwg|@aiwg\/cli)(?:@|$)/.test(arg))) return null;
    return fail('STRICT_WRITER_COMMAND_AMBIGUOUS', entry);
  }
  if (['sh', 'bash', 'dash', 'zsh', 'fish'].includes(bin)) {
    const at = args.findIndex(arg => arg === '-c' || arg === '-lc');
    if (at < 0 || !args[at + 1]) return fail('STRICT_WRITER_COMMAND_AMBIGUOUS', entry);
    const inner = words(args[at + 1], entry);
    if (!aiwgCommand(inner, entry)) return null;
    return fail('STRICT_WRITER_COMMAND_AMBIGUOUS', entry);
  }
  if (bin === 'env') {
    // These wrappers may resolve/download/expand another command. No writer is executed during inventory.
    return fail('STRICT_WRITER_COMMAND_AMBIGUOUS', entry);
  }
  if (bin === 'aiwg') return { script: args[0], launcher: true };
  if (bin === 'node' || bin === 'nodejs' || /^node-v[0-9]/.test(bin)) {
    const generated = verifiedWriterHook(args, entry, capture);
    if (generated) return { script: 'aiwg', launcher: true, hook: true };
    if (['-e', '--eval', '-p', '--print'].includes(args[1] ?? '') && !/aiwg/i.test(args[2] ?? '')) return null;
    if (!processWriterCandidate(args, cwd)) return null;
    let at = 1;
    while (args[at]?.startsWith('-')) {
      const option = args[at++];
      if (option === '--') break;
      if (/^--(?:no-warnings|trace-warnings|enable-source-maps|disable-proto=(?:delete|throw))$/.test(option)) continue;
      if (/^--(?:max-old-space-size|max-semi-space-size|stack-size|stack-trace-limit)=\d+$/.test(option)) continue;
      if (/^--(?:max-old-space-size|max-semi-space-size|stack-size|stack-trace-limit)$/.test(option) && /^\d+$/.test(args[at] ?? '')) { at++; continue; }
      return fail('STRICT_WRITER_COMMAND_AMBIGUOUS', entry);
    }
    if (!args[at]) return fail('STRICT_WRITER_COMMAND_AMBIGUOUS', entry);
    const script = args[at];
    if (basename(script) === 'aiwg' || script.endsWith('/bin/aiwg.mjs') || script === 'bin/aiwg.mjs') return { script: script.includes('/') ? script : `./${script}`, launcher: true };
    if (/\/(?:dist\/)?src\/(?:mcp\/(?:server|cli)|serve\/worker|daemon\/[^/]+)\.(?:mjs|js)$/.test(script)
      || /\/tools\/(?:daemon\/(?:daemon-main|index)|ralph-external\/(?:index|session-launcher|daemon-supervisor|lib\/worker-[^/]+))\.mjs$/.test(script)
      || /\/(?:dist\/)?src\/(?:serve\/worker-[^/]+|decision\/job-worker)\.(?:mjs|js)$/.test(script)) return { script, launcher: false };
    if (processWriterCandidate(['node', script], cwd)) return { script: resolve(cwd(), script), launcher: false };
  }
  if (args[0].endsWith('/bin/aiwg.mjs')) return { script: args[0], launcher: true };
  return null;
}
// Generated hooks that discard stdout through the shell: the exact template minus its fixed redirect.
const DISCARD = ' > /dev/null';
const managedShellHooks = new Set(AIWG_MANAGED_HOOKS.flatMap(hook => hook.group.hooks.map(h => h.command))
  .filter(command => command.endsWith(DISCARD) && !/[|&;<>($`\\*?{}~]/.test(command.slice(0, -DISCARD.length))));
const managedShellCommand = (value: unknown, shell: boolean) =>
  shell && typeof value === 'string' && managedShellHooks.has(value) ? value.slice(0, -DISCARD.length) : value;
export function configuredCommands(config: Record<string, unknown>, path: string): WriterCommand[] {
  const result: WriterCommand[] = [];
  const command = (value: unknown, entry: string, shell: boolean) => {
    if (object(value)) {
      if (value.command === undefined) {
        if (typeof value.url === 'string' || ['prompt', 'agent'].includes(String(value.type))) return;
        fail('STRICT_WRITER_COMMAND_UNPARSEABLE', entry);
      }
      if (typeof value.command === 'string' && shell && !/aiwg/i.test(value.command)) return;
      const args = argv(managedShellCommand(value.command, shell), entry, shell);
      if (value.args !== undefined) {
        if (!Array.isArray(value.args) || !value.args.every(v => typeof v === 'string')) fail('STRICT_WRITER_COMMAND_UNPARSEABLE', entry);
        args.push(...value.args as string[]);
      }
      const env: Record<string, string> = {};
      if (value.env !== undefined) {
        if (!object(value.env) || !Object.values(value.env).every(v => typeof v === 'string')) fail('STRICT_WRITER_COMMAND_UNPARSEABLE', entry);
        const selectors = value.env as Record<string, string>;
        for (const name of ['PATH', 'AIWG_CONFIG', 'AIWG_ROOT', 'HOME']) if (typeof selectors[name] === 'string') env[name] = selectors[name];
      }
      if (value.cwd !== undefined && typeof value.cwd !== 'string') fail('STRICT_WRITER_COMMAND_UNPARSEABLE', entry);
      result.push({ entry, argv: args, env, ...(typeof value.cwd === 'string' ? { cwd: value.cwd } : {}) });
    } else {
      if (typeof value === 'string' && shell && !/aiwg/i.test(value)) return;
      result.push({ entry, argv: argv(managedShellCommand(value, shell), entry, shell), env: {} });
    }
  };
  for (const key of ['mcpServers', 'mcp_servers', 'mcp', ...(path.endsWith('mcp-servers.json') ? ['servers'] : [])]) {
    if (config[key] === undefined) continue;
    if (!object(config[key])) fail('STRICT_WRITER_CONFIG_UNAVAILABLE', `${path}#${key}`);
    for (const [name, value] of Object.entries(config[key] as object)) command(value, `${path}#${key}.${name}`, false);
  }
  const hooks = (value: unknown, entry: string): void => {
    if (Array.isArray(value)) { value.forEach((v, i) => hooks(v, `${entry}[${i}]`)); return; }
    if (object(value)) {
      if ('command' in value || 'type' in value && !('hooks' in value)) command(value, entry, true);
      else for (const [key, child] of Object.entries(value)) { if (key !== 'matcher') hooks(child, `${entry}.${key}`); }
    } else command(value, entry, true);
  };
  if (config.hooks !== undefined) hooks(config.hooks, `${path}#hooks`);
  if (config.notify !== undefined && !(Array.isArray(config.notify) && config.notify.length === 0)) command(config.notify, `${path}#notify`, true);
  return result;
}

/** Resolve a Node main file even when a symlink or renamed copy has no extension. */
function aiwgMainFile(arg: string, cwd: () => string, main = false): boolean {
  if (basename(arg) === 'aiwg' || /(?:^|\/)bin\/aiwg\.mjs$/.test(arg) || /\.((?:claude|codex|muse|factory))\/hooks\/aiwg-[\w-]+\.(?:cjs|js)$/.test(arg)) return true;
  try {
    const actual = realpathSync(isAbsolute(arg) ? arg : resolve(cwd(), arg));
    if (!statSync(actual).isFile()) return false;
    let directory = dirname(actual);
    for (let depth = 0; depth < 12; depth++) {
      try { return ['aiwg', '@aiwg/cli'].includes(JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')).name); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false; }
      const parent = dirname(directory); if (parent === directory) break; directory = parent;
    }
  } catch (error) {
    // A running AIWG process whose install was removed (cleaned npx cache, removed nvm version, uninstalled
    // package) must stay a candidate so the inventory refuses it instead of silently losing a live writer.
    if (main && ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '') && /(?:^|[\/._-])aiwg(?:$|[\/._@-])/i.test(arg)) return true;
  }
  return false;
}
/** Readable argv must reference an AIWG entry before any executable identity is required. */
export function processWriterCandidate(args: string[], cwd: () => string): boolean {
  if (basename(args[0] ?? '') === 'aiwg' || /(?:^|\/)bin\/aiwg\.mjs$/.test(args[0] ?? '')) return true;
  // A supervisor's child command is not its own Node main module. Inventory the child PID.
  if (args[1] && !args[1].startsWith('-')) return aiwgMainFile(args[1], cwd, true);
  return args.slice(1).some(arg => arg.includes('Unsafe AIWG hook path')
    || arg.includes('.factory/hooks/aiwg-prompt-discovery.cjs') || aiwgMainFile(arg, cwd));
}
