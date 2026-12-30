// Repair descriptive skill prose without recovering permission or tool fields.
import { parseDocument } from 'yaml';
import { splitFrontmatter, repairYamlFields } from './frontmatter.mjs';

export function normalizeSkillFrontmatter(content, source = 'SKILL.md') {
  const input = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const { frontmatter } = splitFrontmatter(input);
  if (frontmatter === null) {
    if (/^---[ \t]*(?:\r?\n|$)/.test(input)) {
      throw new Error(`${source}: invalid skill header: missing closing ---; close the header and quote the value of name and description`);
    }
    return content; // Preserve legacy skills without a header.
  }
  const document = parseDocument(`${frontmatter}\n`);
  if (!document.errors.length && !document.warnings.length) return content;
  try {
    const repaired = repairYamlFields(frontmatter, ['name', 'description']);
    const checked = parseDocument(`${repaired}\n`);
    if (checked.errors.length || checked.warnings.length) {
      throw checked.errors[0] || checked.warnings[0];
    }
    const metadata = checked.toJS();
    for (const key of ['name', 'description']) {
      if (typeof metadata?.[key] !== 'string' || !metadata[key].trim()) {
        throw new Error(`cannot recover non-empty ${key}`);
      }
    }
    const start = content.indexOf('\n') + 1;
    return content.slice(0, start) + repaired + content.slice(start + frontmatter.length);
  } catch (error) {
    throw new Error(`${source}: invalid skill header: ${error.message.split('\n')[0]}; fix the YAML and quote the value, for example description: "Use when: things break: badly"`);
  }
}
