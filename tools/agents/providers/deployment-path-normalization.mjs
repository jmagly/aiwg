// Restore logical paths, including JSON-escaped Windows paths, before promotion.
import fs from 'node:fs';
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function deploymentPathNormalizer({ mappings, sourceMappings, snapshotRoot, corpusRoot, stage, target }, realpath = fs.realpathSync.native) {
  const ordered = [...[...mappings].sort((a, b) => b.to.length - a.to.length),
    ...[...sourceMappings].sort((a, b) => b.to.length - a.to.length),
    { to: snapshotRoot, from: corpusRoot }, { to: stage, from: target }];
  const replacements = ordered.filter(item => item.to).flatMap(({ to, from }) => {
    const aliases = new Set([to]);
    try { aliases.add(realpath(to)); } catch { /* removed or synthetic staging input */ }
    return [...aliases].map(alias => {
      const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(alias);
      const pattern = alias.split(/[\\/]/).map(escape).join(windows ? '[/\\\\]' : '/');
      return [new RegExp(pattern, windows ? 'gi' : 'g'), from];
    });
  });
  const normalize = value => {
    for (const [pattern, replacement] of replacements) value = value.replace(pattern, () => replacement);
    return value;
  };
  return content => {
    // Decode JSON string tokens before mapping; retain the original document layout.
    // Replacing raw Windows prefixes in serialized JSON misses doubled backslashes.
    try { JSON.parse(content); } catch { return normalize(content); }
    return content.replace(/"(?:[^"\\]|\\.)*"/g, token => {
      const value = JSON.parse(token), mapped = normalize(value);
      return value === mapped ? token : JSON.stringify(mapped);
    });
  };
}
