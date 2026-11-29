// Check and index UX stage records beneath the existing routed artifact root.
import fs from 'node:fs';
import path from 'node:path';
import { resolveProjectAiwgDirForWrite } from '../config/project-artifacts.js';

export const UX_STAGES = ['00-brief.md', '01-research.md', '02-structure.md',
  '03-direction.md', '04-screens.md', '05-build.md', '06-verify.md', '07-handoff.md'];
export type UxTier = 'quick' | 'standard' | 'full';

export function requiredUxFiles(tier: UxTier, reviewOnly: boolean): string[] {
  if (!['quick', 'standard', 'full'].includes(tier)) throw new Error('Unknown UX tier');
  return UX_STAGES.filter((_, stage) => !(tier === 'quick' && [1, 2].includes(stage))
    && !(reviewOnly && stage === 5));
}

// Examples and HTML comments cannot supply machine-readable completion fields.
function recordBody(text: string): string {
  let fence: string | undefined;
  return text.replace(/<!--[\s\S]*?(?:-->|$)/g, '').split(/\r?\n/).filter(line => {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length
        && line.trim() === marker) fence = undefined;
      return false;
    }
    if (marker) { fence = marker; return false; }
    return true;
  }).join('\n');
}

function section(text: string, heading: string): string {
  const parts = recordBody(text).split(`\n## ${heading}\n`);
  return parts.length === 2 ? parts[1].split(/^## /m)[0].trim() : '';
}

function field(text: string, name: string): string | undefined {
  const values = text.split(/\r?\n/).filter(line => line.startsWith(`${name}:`))
    .map(line => line.slice(name.length + 1).trim());
  return values.length === 1 ? values[0] : undefined;
}

function answered(value: string | undefined): boolean {
  return !!value && !/pending|\btbd\b|\btodo\b|\bunknown\b|[<>\[\]{}]/i.test(value)
    && !/^(none|n\/a|stop|cancelled|rejected)$/i.test(value);
}

function dateValid(value: string | undefined): boolean {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

export function inspectUxHandoff(records: Record<string, string>) {
  const gaps: string[] = [];
  const brief = recordBody(records[UX_STAGES[0]] ?? '');
  const tierValue = field(brief, 'Tier');
  const validTier = ['quick', 'standard', 'full'].includes(tierValue ?? '');
  const tier = validTier ? tierValue as UxTier : undefined;
  const review = field(brief, 'Review-only');
  if (!validTier) gaps.push('00-brief.md: Tier must be quick, standard or full (stage 0)');
  if (!['true', 'false'].includes(review ?? '')) gaps.push('00-brief.md: Review-only must be true or false (stage 0)');
  // Invalid metadata never reduces the required set.
  const required = requiredUxFiles(tier ?? 'full', review === 'true');
  for (const file of required) {
    const body = recordBody(records[file] ?? '');
    if (!body.trim()) gaps.push(`${file}: missing or empty (stage ${file.slice(1, 2)})`);
    else {
      if (field(body, 'Status')?.toLowerCase() !== 'complete') gaps.push(`${file}: Status must be Complete`);
      if (field(body, 'Gaps')?.toLowerCase() !== 'none') gaps.push(`${file}: Gaps must be none`);
    }
  }
  const gates: Record<string, string> = {};
  for (const [gate, file] of [['A', UX_STAGES[0]], ['B', UX_STAGES[3]], ['C', UX_STAGES[7]]]) {
    const sections = recordBody(records[file] ?? '').split(new RegExp(`^## Gate ${gate}\\s*$`, 'm'));
    const section = sections.length === 2 ? sections[1].split(/^## /m)[0] : '';
    const answer = field(section, 'Answer');
    const date = field(section, 'Date');
    const by = field(section, 'By');
    if (field(section, 'Decision') !== 'approved' || !answered(answer) || !answered(by) || !dateValid(date)) {
      gaps.push(`${file}: Gate ${gate} needs approved Decision, human Answer, By and valid Date`);
    }
    gates[gate] = `Gate ${gate}: ${answer ?? 'pending'} (${date ?? 'pending'}; ${by ?? 'pending'})`;
  }
  const verification = recordBody(records[UX_STAGES[6]] ?? '');
  if (field(verification, 'Blocking')?.toLowerCase() !== 'none') gaps.push('06-verify.md: Blocking must be none (stage 6)');
  if (field(verification, 'Evidence gaps')?.toLowerCase() !== 'none') gaps.push('06-verify.md: Evidence gaps must be none (stage 6)');
  if (!section(verification, 'Verification results')) gaps.push('06-verify.md: Verification results are missing (stage 6)');
  return { complete: gaps.length === 0, tier, reviewOnly: review === 'true', required, gaps, gates, verification };
}

function regularFile(file: string): boolean {
  try { return fs.lstatSync(file).isFile(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}

function directory(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.lstatSync(dir).isDirectory()) throw new Error(`UX directory must not be a symlink: ${dir}`);
}

export function writeUxHandoffIndex(options: { projectDir: string; slug: string; now?: Date; env?: NodeJS.ProcessEnv }) {
  const { slug, projectDir, env = process.env, now = new Date() } = options;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error('UX slug must be kebab-case');
  const artifactRoot = resolveProjectAiwgDirForWrite(projectDir, env);
  directory(artifactRoot);
  const ux = path.join(artifactRoot, 'ux');
  directory(ux);
  const runDir = path.join(ux, slug);
  directory(runDir);
  const records: Record<string, string> = {};
  for (const file of UX_STAGES) {
    const target = path.join(runDir, file);
    if (regularFile(target)) records[file] = fs.readFileSync(target, 'utf8');
  }
  const result = inspectUxHandoff(records);
  const verificationSummary = [section(result.verification, 'Verification results') || 'Missing verification results.', '',
    `Blocking: ${field(result.verification, 'Blocking') ?? 'missing or ambiguous'}`,
    `Evidence gaps: ${field(result.verification, 'Evidence gaps') ?? 'missing or ambiguous'}`].join('\n');
  const title = records[UX_STAGES[0]]?.match(/^# (.+)$/m)?.[1] ?? slug;
  const date = now.toISOString().slice(0, 10);
  const rows = UX_STAGES.map(file => {
    const owner = section(records[file] ?? '', 'Capability owners').replace(/\s+/g, ' ').replaceAll('|', '\\|');
    return `| ${file.slice(0, 2)} | [${file}](${file}) | ${owner || 'unrecorded'} | ${
      result.required.includes(file) ? (records[file]?.trim() ? 'Present' : 'Missing') : 'Not required'} |`;
  });
  const index = [
    `# ${title}`, '', `Status: ${result.complete ? 'Complete' : 'Incomplete'}`,
    `Tier: ${result.tier ?? 'unknown'}`, `Review-only: ${result.reviewOnly}`, `Date: ${date}`, '',
    '## What this is', '', section(records[UX_STAGES[0]] ?? '', 'Brief')
      || 'See [the brief](00-brief.md) for goals, audience and scope.', '',
    '## Decisions', '', ...Object.values(result.gates).map(gate => `- ${gate}`), '',
    '## Artifacts', '', '| Stage | File | Owner tool | Requirement |', '|---|---|---|---|', ...rows, '',
    '## Verification', '', verificationSummary, '',
    '## Gaps', '', ...(result.gaps.length ? result.gaps.map(gap => `- ${gap}`) : ['none']), '',
    '## Next action', '', result.complete ? 'Handoff records are complete; retain evidence for review.'
      : 'Return to the stages named in Gaps; resolve findings and rerun ux-handoff-index.', '',
  ].join('\n');
  const indexPath = path.join(runDir, 'index.md');
  if (fs.existsSync(indexPath) && !regularFile(indexPath)) throw new Error('UX index must be a regular file');
  const output = fs.openSync(indexPath, fs.constants.O_WRONLY | fs.constants.O_CREAT
    | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(output, index); } finally { fs.closeSync(output); }
  if (result.complete) {
    const activity = path.join(artifactRoot, 'activity.log');
    if (fs.existsSync(activity) && !regularFile(activity)) throw new Error('Activity log must be a regular file');
    const event = `ux | ${slug} handoff complete (${result.tier})`;
    const existing = fs.existsSync(activity) ? fs.readFileSync(activity, 'utf8') : '';
    if (!existing.split('\n').some(line => line.endsWith(event))) {
      const log = fs.openSync(activity, fs.constants.O_WRONLY | fs.constants.O_CREAT
        | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW, 0o600);
      try {
        fs.writeFileSync(log, `${existing && !existing.endsWith('\n') ? '\n' : ''}## [${date} ${now.toISOString().slice(11, 16)}] ${event}\n`);
      } finally { fs.closeSync(log); }
    }
  }
  return { ...result, artifactRoot, indexPath };
}
