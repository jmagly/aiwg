// Explicit update selectors shared by refresh and upgrade; no credential values.
export function updateInputs(args: string[]) {
  const result: { channel?: string; version?: string; manager?: string; offline?: boolean } = {};
  for (const key of ['channel', 'version', 'manager'] as const) {
    const flag = `--${key}`;
    const index = args.indexOf(flag);
    if (index < 0) continue;
    const value = args[index + 1];
    if (!value || value.startsWith('-') || args.lastIndexOf(flag) !== index) throw new Error(`${flag} requires one value`);
    result[key] = key === 'channel' && value === 'latest' ? 'stable' : value;
  }
  if (args.includes('--offline')) result.offline = true;
  return result;
}
