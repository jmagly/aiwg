// Read only installed policy inputs and declared project gates for the PR watcher.
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { parseFrontmatter } from './base-frontmatter.mjs';
import { readSidecarManifest } from './base-files.mjs';

function read(file) {
  try {
    const stat = fs.lstatSync(file);
    return stat.isFile() && stat.nlink === 1 ? fs.readFileSync(file, 'utf8') : '';
  } catch { return ''; }
}

export function markdownSection(body, title) {
  const lines = body.split(/\r?\n/), result = [];
  let depth = 0;
  for (const line of lines) {
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      if (depth && heading[1].length <= depth) break;
      if (!depth && heading[2] === title) { depth = heading[1].length; continue; }
    }
    if (depth) result.push(line);
  }
  return result.join('\n').trim();
}

export function readPrStewardSources(root, opts = {}) {
  // The current pass supplies selected sources; earlier passes supply deployed files.
  // Never walk the package catalog: an uninstalled framework is not project policy.
  const selectedRule = name => opts.ruleDelivery
    ? opts.ruleDelivery.rules.find(rule => path.basename(rule.file) === `${name}.md`)?.file
    : (opts.ruleFiles || []).find(file => path.basename(file) === `${name}.md`);
  const rule = name => {
    const selected = selectedRule(name);
    if (selected) return read(selected);
    // The activation plan includes summary/core rules that have no native copy.
    // When a plan is present it also excludes retired, still-on-disk rules.
    if (opts.ruleDelivery) return '';
    return read(path.join(root, '.claude/rules', `${name}.md`))
      || read(path.join(root, '.claude/rules', `core-${name}.md`));
  };
  const selected = (opts.skillDirs || []).find(dir => path.basename(dir) === 'aiwg-pr');
  const deployed = path.join(root, '.claude/skills/aiwg-pr');
  const source = selected || readSidecarManifest(deployed)?.skillSource;
  const skill = read(path.join(deployed, 'SKILL.md')) || (selected ? read(path.join(selected, 'SKILL.md')) : '');
  // Resolve the template relative to the installed skill's owning bundle.
  const template = source ? read(path.resolve(source, '../../templates/pull-requests/description.md')) : '';
  const attribution = rule('no-attribution');
  const core = selectedRule('no-attribution');
  const attributionCore = (core && read(core.replace(/\.md$/, '.core.md'))) || attribution;
  return { delivery: rule('delivery-policy'), skill, template,
    attribution: parseFrontmatter(attributionCore).body, gates: projectGates(root) };
}

function projectGates(root) {
  const commands = new Set();
  // CI gate declarations are data: do not execute shell fragments or infer scripts
  // merely because package.json happens to expose them.
  for (const dir of ['.gitea/workflows', '.github/workflows']) {
    const base = path.join(root, dir);
    let entries;
    try { entries = fs.readdirSync(base).sort(); } catch { continue; }
    for (const name of entries.filter(name => /^ci\.ya?ml$/.test(name))) {
      const workflow = yaml.load(read(path.join(base, name)));
      for (const job of Object.values(workflow?.jobs || {})) for (const step of job.steps || []) {
        for (const match of String(step.run || '').matchAll(/\bnpm (?:run ((?:lint|typecheck|build|test)(?:[:.-][\w.-]+)*)|(test))(?![\w:.-])/g)) {
          commands.add(match[1] ? `npm run ${match[1]}` : 'npm test');
        }
      }
    }
  }
  return [...commands];
}

export function renderInstalledPrInstructions(sources) {
  const lines = [];
  const discovery = markdownSection(sources.skill || '', 'Before editing');
  if (discovery) lines.push('## Workflow (installed aiwg-pr)', discovery, '');
  if (sources.attribution) {
    // The compact rule is authoritative; full rules are linked rather than inlined.
    const core = sources.attribution.replace(/^<!-- aiwg:managed[^\n]*-->\r?\n/gm, '').split(/\n\s*\n/).filter(block => !block.startsWith('#') && !block.startsWith('Full rule:'));
    lines.push('## No AI attribution (installed no-attribution)',
      core.slice(0, 1).join('\n'), 'Read the full rule: `aiwg show rule no-attribution --body`.', '');
  }
  const sections = [...(sources.template || '').matchAll(/^## (.+)$/gm)].map(match => match[1]);
  if (sections.length) lines.push('## PR description (installed pull-request-description)',
    `Required sections: ${sections.join('; ')}. Record exact verification commands and pass/fail counts; explain skipped checks.`, '');
  if (sources.gates?.length) lines.push('## Project CI gates (ci.yml)',
    'Before pushing a fix, run the applicable project gates and record results:',
    ...sources.gates.map(command => `- \`${command}\``), '');
  return lines.join('\n');
}
