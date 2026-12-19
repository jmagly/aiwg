// Recognize generated hook loaders by regenerating their complete template, never by executing them.
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { verifiedHookCommand, isUnguardedUserHookCommand } from '../../extensions/verified-hook-command.js';
import { managedFactoryHooks } from '../../smiths/hook-bridge/factory-translator.js';
import type { Capture } from './writer-runtime.js';

export function verifiedWriterHook(args: string[], entry: string, capture?: Capture): boolean {
  if (!['-e', '--eval'].includes(args[1] ?? '')) return false;
  const code = args[2] ?? '';
  if (!/aiwg/i.test(code)) return false;
  const fail = (): never => { throw new Error(`STRICT_WRITER_COMMAND_AMBIGUOUS: ${entry}`); };
  if (args.length !== 3) return fail();
  const command = `node -e "${code}"`;
  // The Factory generator has one constant launcher (and no interpolated code).
  const factory = managedFactoryHooks()[1].command;
  if (factory === `node -e '${code.replaceAll("'", "'\"'\"'")}'`) return true;
  const encoded = /const c=JSON\.parse\(Buffer\.from\('([A-Za-z0-9+/=]+)','base64'\)\.toString\(\)\);/.exec(code)?.[1];
  if (!encoded) return fail();
  try {
    const data = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    if (!data || typeof data.anchor !== 'string' || !isAbsolute(data.anchor) || typeof data.relative !== 'string'
      || !(/^(?:\.(?:claude|codex|muse|cursor|agents)\/hooks|hooks|agent-hooks)\/aiwg-(?:authorization|permissions|session|prompt-discovery|trace)\.(?:cjs|js)$/.test(data.relative))
      || !Array.isArray(data.args) || !data.args.every((arg: unknown) => typeof arg === 'string')) return fail();
    const path = resolve(data.anchor, data.relative);
    if (realpathSync(path) !== path) return fail();
    const bytes = capture ? capture(path) : readFileSync(path);
    if (!bytes) return fail();
    for (const scope of ['project', 'user'] as const) {
      const expected = verifiedHookCommand(data.anchor, data.relative, bytes, data.args, scope);
      // Retired PermissionRequest loaders used the same template with an event deferral guard.
      const retiredGuard = data.relative === '.claude/hooks/aiwg-permissions.cjs' && data.args.length === 0
        ? "try{const project=p.resolve(process.env.CLAUDE_PROJECT_DIR||process.cwd());if(project!==c.anchor){const groups=JSON.parse(fs.readFileSync(p.join(project,'.claude/settings.json'),'utf8')).hooks?.PermissionRequest;if(Array.isArray(groups)&&groups.some(g=>Array.isArray(g?.hooks)&&g.hooks.some(h=>h?.type==='command'&&h._aiwg_managed===true&&h._aiwg_id==='aiwg-permissions'&&typeof h.command==='string'&&h.command.trim())))process.exit(0);}}catch{}" : '';
      if (command === expected || scope === 'user' && retiredGuard && command === expected.replace('const root=c.projectEnv', `${retiredGuard}const root=c.projectEnv`) || isUnguardedUserHookCommand(command, expected, data.relative, data.args)) return true;
    }
  } catch { return fail(); }
  return fail();
}
