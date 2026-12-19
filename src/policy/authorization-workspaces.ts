// Canonical layered workspace bindings are shared by capture, matchers and portable proofs.
import { realpathSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { canonicalJson } from '../security/artifact-trust.js';
import { payloadDigest } from '../effects/identity.js';
import type { HitlLayer } from './hitl-types.js';
export function canonicalWorkspaces(paths: string[]): string[] { return [...new Set(paths)].sort(); }
export function layeredWorkspaces(workspace: string, layers: HitlLayer[]): string[] {
  return canonicalWorkspaces([realpathSync(workspace), ...layers.filter(l => isAbsolute(l.source)).map(l => realpathSync(dirname(dirname(l.source))))]);
}
export function exactWorkspaceTargets(targets: string[], paths: string[]): boolean {
  const actual = targets.filter(t => t.startsWith('workspace:'));
  const expected = canonicalWorkspaces(paths).map(path => `workspace:${path}`);
  return expected.length > 0 && canonicalJson(actual) === canonicalJson(expected);
}
export function workspaceTargetsDigest(targets: string[]): string {
  const workspaces = targets.filter(t => t.startsWith('workspace:'));
  if (!workspaces.length || !exactWorkspaceTargets(targets, workspaces.map(t => t.slice(10)))) throw new Error('NONCANONICAL_WORKSPACE_TARGETS');
  // Preserve already-issued single-workspace proofs; the body digest binds every target too.
  return payloadDigest(workspaces.length === 1 ? workspaces[0].slice(10) : canonicalJson(workspaces));
}
