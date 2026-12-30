// Decode frontmatter with YAML and serialize scalar edits without changing unrelated fields.
import { parse, parseDocument, stringify } from 'yaml';

export function splitFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/);
  return match ? { frontmatter: match[1], body: match[2] }
    : { frontmatter: null, body: content };
}

const isComment = line => /^\s*#/.test(line);

/** Split a mapping into top-level fields, keeping their raw lines for YAML parsing. */
function topLevelFields(frontmatter) {
  const fields = [];
  const parts = frontmatter.split(/(\r?\n)/);
  let start = 0;
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i];
    const key = /^([\w-]+):(?=\s|$)/.exec(line)?.[1];
    if (key) fields.push({ key, start, lines: [line] });
    else if (fields.length) fields.at(-1).lines.push(line);
    start += line.length + (parts[i + 1]?.length ?? 0);
  }
  return fields;
}

/**
 * Hand-written commands often leave text unquoted that YAML rejects, such as
 * `description: Use when: ...`. Read each valid field as YAML and take the rest literally,
 * so one such field neither blocks a deployment nor damages the others.
 */
function recoverMetadata(frontmatter) {
  const metadata = {};
  for (const { key, lines } of topLevelFields(frontmatter)) {
    let value;
    try { value = parse(`${lines.join('\n')}\n`)[key]; }
    catch {
      const [first, ...rest] = lines;
      value = [first.slice(key.length + 1), ...rest.filter(line => !isComment(line))]
        .map(line => line.trim()).filter(Boolean).join(' ');
    }
    if (value !== null && value !== undefined) metadata[key] = value;
  }
  return metadata;
}

export function parseYamlMetadata(frontmatter) {
  let metadata;
  try { metadata = parse(`${frontmatter}\n`); }
  catch { return recoverMetadata(frontmatter); }
  if (metadata === null) return {};
  return typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : recoverMetadata(frontmatter);
}

/** Repair only plain prose fields; every other byte must remain valid YAML. */
export function repairYamlFields(frontmatter, keys) {
  const fields = topLevelFields(frontmatter);
  const metadata = parseYamlMetadata(frontmatter);
  let repaired = frontmatter;
  for (const { key, start, lines } of fields.reverse()) {
    if (!keys.includes(key)) continue;
    try { parse(`${lines.join('\n')}\n`); continue; } catch { /* recover prose below */ }
    const raw = lines[0].slice(key.length + 1).trim();
    if (!raw || /^[\[\]{},'"|>&*!%@`]/.test(raw)
      || lines.slice(1).some(line => line.trim() && !isComment(line))) {
      throw new Error(`cannot safely recover ${key}; quote the value with YAML double quotes`);
    }
    // Only replace the malformed line. Its separator and following comments stay in place.
    repaired = repaired.slice(0, start) + `${key}: ${yamlScalar(metadata[key])}`
      + repaired.slice(start + lines[0].length);
  }
  parse(`${repaired}\n`); // Reject duplicate keys, damaged restrictions and ambiguous structure.
  return repaired;
}

export function yamlScalar(value, original) {
  // Retain a correct single-line spelling, including existing quote style.
  if (original && !/[\r\n]/.test(original)) {
    try { if (parse(original) === value) return original; } catch { /* serialize below */ }
  }
  return stringify(value, { blockQuote: false, lineWidth: 0, singleQuote: false, doubleQuotedAsJSON: true,
    ...(typeof value === 'object' ? { collectionStyle: 'flow' } : {}) }).trimEnd();
}

export function yamlField(frontmatter, key, fallback = '') {
  const value = parseYamlMetadata(frontmatter)[key] ?? fallback;
  if (value === '') return '';
  const original = frontmatter.match(new RegExp(`^${key}:[ \\t]*([^\\r\\n]*)`, 'm'))?.[1]?.trim();
  return yamlScalar(value, original);
}

export function replaceYamlField(frontmatter, key, value) {
  const document = parseDocument(`${frontmatter}\n`);
  if (document.errors.length) {
    const field = `${key}: ${yamlScalar(value)}`;
    const fields = topLevelFields(frontmatter);
    if (!fields.some(entry => entry.key === key)) return `${frontmatter}\n${field}`;
    return fields.map(entry => entry.key === key ? field : entry.lines.join('\n')).join('\n');
  }
  const node = document.get(key, true);
  if (!node?.range) return `${frontmatter}\n${key}: ${yamlScalar(value)}`;
  // A block scalar's range includes its last newline; restore the key separator.
  const [start, end] = node.range;
  const suffix = frontmatter.slice(end);
  return frontmatter.slice(0, start) + yamlScalar(value)
    + (frontmatter.slice(start, end).endsWith('\n') && suffix ? '\n' : '') + suffix;
}

export function preserveDescription(original, transformed) {
  const source = splitFrontmatter(original);
  const target = splitFrontmatter(transformed);
  if (source.frontmatter === null || target.frontmatter === null) return transformed;
  const description = parseYamlMetadata(source.frontmatter).description;
  if (typeof description !== 'string' || parseYamlMetadata(target.frontmatter).description === description) return transformed;
  return `---\n${replaceYamlField(target.frontmatter, 'description', description)}\n---\n${target.body}`;
}
