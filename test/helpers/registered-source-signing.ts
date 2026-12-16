// Synthetic registration feeds the production key selector; it never injects a signing provider.
import { vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import * as host from '../../src/effects/host.js';
import { accountPaths } from '../../src/effects/host-registry/files.mjs';
import * as identity from '../../src/effects/host-registry/identity.mjs';
import * as artifactsRuntime from '../../src/config/project-artifacts-runtime.mjs';
import * as artifacts from '../../src/config/project-artifacts.js';
import * as keys from '../../src/effects/keys.js';
import * as trust from '../../src/security/artifact-trust.js';
import * as workspace from '../../src/effects/host-registry/workspace-identity.mjs';
import * as keyring from '../../src/effects/keyring.js';
import { enrollSyntheticSession } from './registered-signing-fixture.mjs';
const modules: Record<string, unknown> = { 'effects/host-registry/files.mjs': { accountPaths },
  'effects/host-registry/identity.mjs': identity, 'config/project-artifacts-runtime.mjs': artifactsRuntime,
  'config/project-artifacts.js': artifacts, 'effects/keys.js': keys, 'security/artifact-trust.js': trust,
  'effects/host-registry/workspace-identity.mjs': workspace, 'effects/keyring.js': keyring };
const original = host.effectSession;
export async function registerSourceSession(session: Awaited<ReturnType<typeof host.effectSession>>, file: string, initialize = true) {
  vi.stubEnv('AIWG_CONFIG', join(accountPaths().account.homedir, '.config/aiwg'));
  // Sessions snapshot their environment before fixture registration.
  session.env = { ...session.env, AIWG_CONFIG: process.env.AIWG_CONFIG };
  await enrollSyntheticSession(session, async (name: string) => {
    if (!modules[name]) throw new Error(`Unknown synthetic module: ${name}`);
    return modules[name];
  }, file, initialize);
  return session;
}
export function installRegisteredAccountSigning(secret: string) {
  const file = join(accountPaths().account.homedir, 'registered-source/synthetic-ledger-key');
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, secret, { mode: 0o600 });
  vi.spyOn(host, 'effectSession').mockImplementation(async (project, subsystem, deps = {}) =>
    registerSourceSession(await original(project, subsystem, deps), file));
}

export async function unenrollSourceFixture(directory: string) {
  const { readRegistry } = await import('../../src/effects/host-registry/store.mjs');
  const { registryKeysCommand } = await import('../../src/cli/handlers/effect-registry.js');
  const view = await readRegistry();
  const project = view.registry.projects.find(p => p.workspace.path === directory);
  if (!project) return;
  const result = await registryKeysCommand({ cwd: directory, args: ['keys', 'unenroll', '--workspace', directory,
    '--expected-registry-digest', view.digest, '--reason', 'remove synthetic fixture', '--interactive', '--format', 'json'] } as any, {}, { confirm: async () => {} });
  if (result?.exitCode !== 0) throw new Error(result?.message);
  if (!(await readRegistry()).registry.tombstones.some(t => t.id === project.id)) throw new Error('Missing fixture tombstone');
}
