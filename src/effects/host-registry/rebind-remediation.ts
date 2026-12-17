// Render a concrete ordinary rebind preview; names suggest candidates but never confer enrollment.
import { resolve } from 'node:path';
import type { Session } from '../host.js';
import { readDiagnosticRegistry } from './public-view.js';
import { objectDigest } from './operation.js';
import { publicRing } from './inventory.js';
import { filesystemMessage } from './errors.mjs';
export function rebindArgv(session: Session): string[] | null {
  const view = readDiagnosticRegistry(); if (!view) return null;
  const exact = view.registry.projects.find(p => p.workspace.path === resolve(session.projectDir));
  const candidates = exact ? [exact] : view.registry.projects.filter(p => p.tenant === session.scope.tenant && p.project === session.scope.project);
  if (candidates.length !== 1) return null;
  const project = candidates[0], binding = project.routine[session.scope.subsystem] ?? project.routine.custom;
  if (!binding) return null;
  const provider = view.registry.providers.find(p => p.id === binding.providerRef)!;
  const ring = publicRing(session);
  if (ring && ring.key.publicKey !== provider.publicSpkiDer) return null;
  return ['aiwg', 'effect', 'keys', 'rebind', '--workspace', resolve(session.projectDir), '--project-id', project.id,
    '--expected-record-digest', objectDigest(project), '--expected-registry-digest', view.digest,
    '--subsystem', project.routine[session.scope.subsystem] ? session.scope.subsystem : 'custom', '--routine-ref', binding.providerRef,
    ...(provider.kind === 'file' && session.config.keyProvider?.type === 'file' && session.config.keyProvider.path && resolve(session.projectDir, session.config.keyProvider.path) !== provider.path
      ? ['--key-path', resolve(session.projectDir, session.config.keyProvider.path)] : []), '--dry-run'];
}
export function filesystemPrerequisite(code: string): string {
  return filesystemMessage(code);
}
