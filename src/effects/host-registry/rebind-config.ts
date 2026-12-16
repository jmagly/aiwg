// Rebind changes only keyProvider, preserving each physical config and captured policy snapshot.
import { join, dirname } from 'node:path';
import type { AiwgConfig } from '../../config/aiwg-config.js';
import { getConfigPath } from '../../config/control-config-path.js';
import { projectAiwgPath } from '../../config/project-artifacts.js';
import { parsePublicJson } from '../../security/trust-public-io.js';
import { accountPaths, checkedFile, digest } from './files.mjs';
import { optionalPublic } from './inventory.js';
import { immutableSnapshot } from './immutable-snapshot.js';
import { objectDigest, type MutationFile } from './operation.js';
type SelectorConfig = AiwgConfig & { effects?: { keyProvider?: { type: string; ref?: string } } };
import type { HostProject } from './schema-types.js';
export function configPaths(workspace: string): string[] {
  const primary = getConfigPath(workspace), copy = projectAiwgPath(workspace, 'aiwg.config');
  return [...new Set([primary, copy])].filter(path => optionalPublic(path) !== null);
}
export function configWithoutSelector(bytes: Buffer): unknown {
  const value = parsePublicJson(bytes) as SelectorConfig;
  if (value.effects) delete value.effects.keyProvider;
  return value;
}
export function selectorCandidate(bytes: Buffer, ref: string): Buffer {
  const value = parsePublicJson(bytes) as SelectorConfig;
  value.effects ??= {}; value.effects.keyProvider = { type: 'registered', ref };
  return Buffer.from(JSON.stringify(value, null, 2) + '\n');
}
export function reboundPolicySources(old: HostProject, next: HostProject) {
  return old.ceilingPreimages.map(source => {
    const local = getConfigPath(old.workspace.path), copy = join(old.artifactRoot.path, 'aiwg.config');
    const sourcePath = source.sourcePath === local ? getConfigPath(next.workspace.path)
      : source.sourcePath === copy ? join(next.artifactRoot.path, 'aiwg.config') : source.sourcePath;
    return { ...source, sourcePath };
  });
}
export function refreshRebindPolicies(old: HostProject, next: HostProject, files: MutationFile[]): void {
  next.ceilingPreimages = reboundPolicySources(old, next);
  for (const [index, source] of next.ceilingPreimages.entries()) {
    const original = old.ceilingPreimages[index];
    const snapshot = checkedFile(join(accountPaths().security, 'policies', original.digest.slice(7) + '.json'), accountPaths().account.uid);
    const write = files.find(file => file.path === source.sourcePath), before = write?.before ?? optionalPublic(source.sourcePath);
    if (digest(snapshot) !== original.digest || !before || objectDigest(configWithoutSelector(before)) !== objectDigest(configWithoutSelector(snapshot))) throw new Error('REBIND_POLICY_PREIMAGE_CHANGED');
    const after = write?.after ?? before; source.digest = digest(after);
    const path = join(accountPaths().security, 'policies', source.digest.slice(7) + '.json');
    if (!files.some(file => file.path === path)) files.push(immutableSnapshot(path, after));
  }
}
export function oldRebindLayers(old: HostProject, next: HostProject) {
  return reboundPolicySources(old, next).flatMap((source, index) => {
    if (source.sourcePath !== getConfigPath(dirname(dirname(source.sourcePath)))) return [];
    const snapshot = checkedFile(join(accountPaths().security, 'policies', old.ceilingPreimages[index].digest.slice(7) + '.json'), accountPaths().account.uid);
    if (digest(snapshot) !== old.ceilingPreimages[index].digest) throw new Error('HOST_POLICY_SNAPSHOT_INVALID');
    return [{ source: source.sourcePath, policy: (parsePublicJson(snapshot) as AiwgConfig).authorization?.hitl }];
  });
}
