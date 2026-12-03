// Shared Desktop surface contract. No provider calls or settings writes.
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { detectClaudeSurface } from '../cli/provider-surface.js';

export const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
export const managed = (value: unknown, id: string): boolean =>
  object(value) && value._aiwg_managed === true && value._aiwg_id === id;
export const LAUNCH_ID = 'aiwg-desktop-launch';

/** Explicit opt-in is deliberately separate from the provider selector. */
export function desktopApplicable(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AIWG_CLAUDE_SURFACE === 'desktop' || detectClaudeSurface(env) === 'desktop';
}

export function claudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.CLAUDE_CONFIG_DIR || path.join(env.HOME || env.USERPROFILE || os.homedir(), '.claude'));
}

const WORKFLOWS = [
  ['issue-audit', 'Audit project issues', 'Discover and follow the issue-audit workflow. Report findings; do not modify the tracker.'],
  ['best-practices-audit', 'Audit project best practices', 'Discover and follow best-practices-audit. Report findings without changing project files.'],
  ['cost-report', 'Report AIWG usage costs', 'Discover and follow cost-report. Report only locally available usage; do not call providers.'],
  ['lint-gates', 'Check project lint gates', 'Inspect package.json and run the existing lint:* gates applicable to this project. Report failures; do not fix files or install dependencies.'],
] as const;

export function desktopTasks(projectRoot: string, env: NodeJS.ProcessEnv = process.env) {
  const folder = path.resolve(projectRoot);
  const key = createHash('sha256').update(folder).digest('hex').slice(0, 12);
  return WORKFLOWS.map(([workflow, description, prompt]) => {
    const name = `aiwg-${workflow}-${key}`;
    const id = `aiwg-desktop:${key}:${workflow}`;
    const content = `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n_aiwg_managed: true\n_aiwg_id: ${id}\n---\n\nProject folder: ${JSON.stringify(folder)}\n\nRead WORKSPACE.md and AIWG.md, then run aiwg discover before the workflow.\n${prompt}\n`;
    return { name, id, content, file: path.join(claudeConfigDir(env), 'scheduled-tasks', name, 'SKILL.md') };
  });
}

/** Frontmatter must parse and carry BOTH markers; a name match never implies ownership. */
export function managedTask(content: string, id: string): boolean {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  try { return Boolean(frontmatter && managed(parse(frontmatter[1]), id)); }
  catch { return false; }
}

export function scheduledTaskManualStep(projectRoot: string): string {
  return `In Claude Desktop UI, for each AIWG scheduled task set the schedule, folder to ${JSON.stringify(path.resolve(projectRoot))}, model to your approved model, and enabled state to your intended on/off state. These four settings are not stored in SKILL.md; deployment cannot activate a task.`;
}
