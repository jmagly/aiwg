// Render a shell-neutral Node loader that executes only the anchored, reviewed bytes.
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { CLAUDE_HOOK_EVENTS } from './claude-hook-definitions.js';

/** Render one per-event guard; also identifies current loaders in read-only diagnostics. */
export function userHookDeferral(relative: string, args: string[] = []): string {
  const claude = CLAUDE_HOOK_EVENTS.find(hook => hook.relative === relative && JSON.stringify(hook.args) === JSON.stringify(args));
  const muse = relative === '.muse/hooks/aiwg-prompt-discovery.cjs' && args.length === 0;
  if (!claude && !muse) return '';
  const event = claude?.event ?? 'UserPromptSubmit';
  const id = claude?.id ?? 'aiwg-prompt-discovery';
  const registration = claude
    ? `h._aiwg_managed===true&&h._aiwg_id==='${id}'`
    : "records.some(r=>r?.event==='UserPromptSubmit'&&r.id==='aiwg-prompt-discovery'&&(r.group?.matcher||'')===(g.matcher||'')&&r.group?.hooks?.some(v=>v?.type==='command'&&v.command===h.command))";
  return [
    `try{const project=p.resolve(process.env.${claude ? 'CLAUDE' : 'MUSE'}_PROJECT_DIR||process.cwd());`,
    `if(project!==c.anchor){const groups=JSON.parse(fs.readFileSync(p.join(project,'${claude ? '.claude/settings.json' : '.muse/hooks.json'}'),'utf8')).hooks?.${event};`,
    ...(muse ? ["const records=JSON.parse(fs.readFileSync(p.join(project,'.muse/.aiwg-hooks.json'),'utf8')).hooks;"] : []),
    `if(Array.isArray(groups)&&groups.some(g=>Array.isArray(g?.hooks)&&g.hooks.some(h=>h?.type==='command'&&${registration}&&typeof h.command==='string'&&h.command.trim())))process.exit(0);}}catch{}`,
  ].join('');
}

// Preserve recognition of the already-shipped #4267 prompt loader byte-for-byte.
export const CLAUDE_USER_PROMPT_DEFERRAL = userHookDeferral('.claude/hooks/aiwg-prompt-discovery.cjs');

/** Only accept the exact previous loader template, allowing its reviewed digest to age. */
export function isUnguardedUserHookCommand(command: unknown, current: string, relative: string, args: string[] = []): boolean {
  const guard = userHookDeferral(relative, args);
  const normalize = (value: string) => value.replace(/digest\('hex'\)!=='[a-f0-9]{64}'/, "digest('hex')!=='REVIEWED'");
  return !!guard && typeof command === 'string' && normalize(command) === normalize(current.replace(guard, ''));
}

export function verifiedHookCommand(root: string, relative: string, bytes: Buffer, args: string[] = [], scope?: 'project' | 'user') {
  if (relative.split('/').includes('..') || !/^[.\w/-]+\.(?:cjs|js)$/.test(relative)) throw new Error('Invalid managed hook script path');
  const paths = process.platform === 'win32' ? path.win32 : path;
  const anchor = paths.resolve(root);
  const userHome = process.platform === 'win32' ? process.env.USERPROFILE || os.homedir() : os.homedir();
  const user = scope === 'user' || (scope === undefined && anchor === paths.resolve(userHome));
  const projectEnv = !user && relative.startsWith('.claude/') ? 'CLAUDE_PROJECT_DIR' : '';
  // Encoding data avoids shell expansion of $, %, backticks, quotes and backslashes
  // in install paths under sh, cmd.exe and PowerShell. The loader itself contains
  // only single-quoted JS strings inside the shell's double-quoted argument.
  const data = Buffer.from(JSON.stringify({ anchor, relative, args, projectEnv })).toString('base64');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const loader = [
    "const fs=require('node:fs'),p=require('node:path'),M=require('node:module');",
    `const c=JSON.parse(Buffer.from('${data}','base64').toString());`,
    // Providers merge project and user hooks. The project registration wins;
    // keep the global fallback active when this is the home settings itself.
    ...(user ? [userHookDeferral(relative, args)] : []),
    'const root=c.projectEnv?process.env[c.projectEnv]||c.anchor:c.anchor;',
    `const script=p.resolve(root,'${relative}');`,
    "if(p.relative(fs.realpathSync(script),script)!==''||!fs.lstatSync(script).isFile())throw Error('Unsafe AIWG hook path');",
    'const bytes=fs.readFileSync(script);',
    `if(require('node:crypto').createHash('sha256').update(bytes).digest('hex')!=='${hash}')throw Error('AIWG hook changed; redeploy and review');`,
    'process.argv=[process.execPath,script,...c.args];',
    'const m=new M(script);m.filename=script;m.paths=M._nodeModulePaths(p.dirname(script));',
    "m._compile(bytes.toString('utf8'),script);",
  ].join('');
  const guarded = relative === '.claude/hooks/aiwg-authorization.cjs'
    ? `try{${loader}}catch{process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'ask',permissionDecisionReason:'AIWG authorization hook unavailable. Review this tool call.'}}));}`
    : loader;
  return `node -e "${guarded}"`;
}
