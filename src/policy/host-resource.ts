// Host logical resources bypass filesystem mapping only in their designated administrative categories.
export function hostActionResource(resource: string, category: string): boolean {
  if (/^host:effect-policy:[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(resource)) return category === 'admin.policy.write';
  return category === 'admin.effect-keys.write'
    && /^host:(?:effect-key-registry|effect-key-(?:provider|input|tool):[A-Za-z0-9][A-Za-z0-9._-]{0,127})$/.test(resource);
}
