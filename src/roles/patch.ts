// Parse the complete apply_patch envelope before authorizing any file. Diff
// contents are data; only unprefixed headers can introduce additional targets.
export function parseRolePatch(input: unknown): string[] {
  if (typeof input !== 'string' || Buffer.byteLength(input) > 262144 || input.includes('\0')) throw new Error('unparseable apply_patch');
  const lines = input.trimEnd().split('\n');
  if (lines.shift() !== '*** Begin Patch' || lines.pop() !== '*** End Patch') throw new Error('unparseable apply_patch envelope');
  const paths: string[] = [];
  let kind = '', body = 0, moved = false;
  const finish = () => { if (kind && kind !== 'Delete' && !body) throw new Error('empty apply_patch file'); };
  for (const line of lines) {
    const header = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(line);
    if (header) {
      finish(); kind = header[1]; body = 0; moved = false; paths.push(header[2]); continue;
    }
    const move = /^\*\*\* Move to: (.+)$/.exec(line);
    if (move && kind === 'Update' && !body && !moved) { paths.push(move[1]); moved = true; continue; }
    const valid = kind === 'Add' ? line.startsWith('+') : kind === 'Update'
      && (/^[ +\-]/.test(line) || line === '@@' || line.startsWith('@@ ') || line === '*** End of File');
    if (!valid) throw new Error('unparseable apply_patch file body');
    body++;
  }
  finish();
  if (!paths.length || paths.some(path => !path.trim() || path !== path.trim() || /[\r\n\\]/.test(path))) throw new Error('unparseable apply_patch paths');
  return [...new Set(paths)];
}
