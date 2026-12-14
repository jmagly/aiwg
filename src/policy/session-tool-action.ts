// Classify only the initial ordinary-session gate surface; ambiguous gated shell forms require review.
import { realpath } from 'node:fs/promises';
import { toolFileTarget, type PreToolEvent } from '../roles/tool-input.js';
import { canonicalHitlAction } from './hitl-check.js';
import { hitlDigest } from './hitl.js';
import type { HitlAction } from './hitl-types.js';
import { validHitlAction } from './hitl-validation.js';

export interface SessionToolAction { action: unknown; mustAsk: boolean }

/** The entire input and actual cwd are bound; payload-supplied descriptors confer no authority. */
export async function sessionToolDigest(cwd: string, event: PreToolEvent): Promise<string> {
  return hitlDigest({ cwd: await realpath(cwd), tool: event.tool_name, input: event.tool_input });
}

/** Joining streams or discarding output writes no file. */
function withoutHarmlessRedirects(text: string): string {
  return text.replace(/\d*>&\d(?=[\s;|&)]|$)|(?:\d+|&)?>{1,2}\s*\/dev\/null(?=[\s;|&)]|$)/g, ' ');
}

function shellCategory(command: string): string | undefined {
  // This is a conservative detector, never a shell interpreter. Remove quoting/escapes
  // to catch wrapped/concatenated spellings. No safe segment can authorize the rest.
  const text = command.replace(/["'\\]/g, '').toLowerCase();
  if (/\b(push|merge)\b/.test(text)) return 'repo.publish';
  if (/\b(rm|rmdir|unlink|delete|remove-item|del|erase)\b/.test(text)) return 'file.delete';
  if (/(?:^|[\s/])(agents\.md|workspace\.md|aiwg\.md|claude(?:\.local)?\.md|aiwg\.config|\.aiwg-location)\b/i.test(text)
    || /(?:^|[\s/])(?:\.claude|\.codex|\.agents|\.github|\.gitea|rules|policies|hooks)(?:[\s/]|$)/.test(text)) return 'policy.override';
  // Tracker CLIs may contain aliases/extensions. Their unknown forms also ask.
  if (/\b(gh|glab|tea|gitea)\b/.test(text)
    || /\b(curl|http|httpie)\b/.test(text) && /\b(post|put|patch|issues|pulls|tickets)\b/.test(text)) return 'tracker.write';
  if (/\bgit\b/.test(text)) {
    // Only a single unwrapped read command is outside this gate; unknown subcommands
    // can be git aliases. git -C, env, sh -c, chains and substitutions always ask.
    if (!/^git (?:status|diff|log|show|ls-files|rev-parse)(?: [A-Za-z0-9_./:=@-]+)*$/.test(withoutHarmlessRedirects(command).trim())) return 'repo.publish';
  }
  // Shell mutations can target policy aliases. Without a bounded file-tool path,
  // these forms cannot prove that they avoid policy files or outside deletion.
  // Package installs are not install(1).
  if (/\b(cp|mv|(?<!\b(?:npm|pnpm|yarn|bun|pip3?|cargo) )install|tee|sed|perl)\b|(?:^|[^<])>(?!>)/.test(withoutHarmlessRedirects(text))) return 'policy.override';
  return undefined;
}

export async function classifySessionTool(cwd: string, event: PreToolEvent): Promise<SessionToolAction | undefined> {
  const tool = event.tool_name!, input = event.tool_input!;
  const inputDigest = await sessionToolDigest(cwd, event);
  const descriptor = (category: string, resources = ['session-tool']): HitlAction => ({
    category, resources, repo: 'session', environment: 'local', actor: 'claude-session',
    inputDigest, reversible: false, impact: 'high',
  });
  if (['Write', 'Edit', 'MultiEdit'].includes(tool)) {
    const parsed = toolFileTarget(cwd, tool, input);
    if (!parsed) return { action: null, mustAsk: true };
    const action = await canonicalHitlAction(cwd, { ...descriptor('repo.edit', parsed.paths), reversible: true, impact: 'medium' });
    if (!validHitlAction(action)) return { action, mustAsk: true };
    if (action.category !== 'repo.edit') return { action, mustAsk: false };
    // Normal edits remain governed by the harness; only protected files enter this gate.
    if ([parsed.path, ...action.resources].some(path => /(^|\/)(\.aiwg-location|CLAUDE\.local\.md)$/.test(path))) {
      return { action: await canonicalHitlAction(cwd, descriptor('policy.override', parsed.paths)), mustAsk: true };
    }
    return undefined;
  }
  if (tool === 'Bash' || tool === 'PowerShell') {
    if (typeof input.command !== 'string') return { action: null, mustAsk: true };
    const category = shellCategory(input.command);
    if (!category) return undefined;
    // All shell detections are deliberately non-reversible/high impact, including
    // ambiguous forms, so broad grants can never approve a fragment of a command.
    return { action: await canonicalHitlAction(cwd, descriptor(category)), mustAsk: true };
  }
  if (tool === 'apply_patch') return { action: null, mustAsk: true };
  if (/(github|gitlab|gitea|tracker|jira|linear)/i.test(tool)
    && (/(write|create|update|delete|remove|close|merge|push|comment|edit|transition|request|save|add|set|submit|resolve|reopen)/i.test(tool)
      || !/^(get|list|read|search|fetch|view)(?:_|$)/i.test(tool.split('__').at(-1)!))) {
    return { action: await canonicalHitlAction(cwd, descriptor('tracker.write')), mustAsk: false };
  }
  return undefined;
}
