// Adoption and rebind preserve credential/signing separation at planning and frozen rechecks.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { copyFileSync, mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { publicRegistrationFixture } from '../../../fixtures/effects/public-registration.js';
import { readRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { digest } from '../../../../src/effects/host-registry/files.mjs';
import { parseRegistryArgs } from '../../../../src/effects/host-registry/arguments.js';
import { prepareAdoption } from '../../../../src/effects/host-registry/adopt.js';
import { prepareRebind } from '../../../../src/effects/host-registry/rebind.js';
import { objectDigest, operationOutput, terminalOperation } from '../../../../src/effects/host-registry/operation.js';
import { loadOperationProposal } from '../../../../src/effects/host-registry/proposal.js';
import { initLedgerKeyring, openEffectLedger } from '../../../../src/effects/ledger.js';
import { staticKeyProvider } from '../../../../src/effects/keys.js';
import { testKey } from '../helpers.js';

let h: Awaited<ReturnType<typeof publicRegistrationFixture>>;
beforeEach(async () => {
  h = await publicRegistrationFixture(home => { vi.stubEnv('HOME', home); vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg')); });
});
afterEach(() => { h?.cleanup(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
async function credential(path: string) {
  const result = await h.register('credential-input', { id: 'token', kind: 'private-file', path });
  expect(result.exitCode, JSON.stringify(result.body)).toBe(0);
}
async function adoption(path: string) {
  const workspace = join(h.home, 'second'); mkdirSync(join(workspace, '.aiwg'), { recursive: true, mode: 0o700 });
  const config = Buffer.from(JSON.stringify({ effects: { tenant: 'local', project: 'second', keyProvider: { type: 'file', path } } }));
  writeFileSync(join(workspace, '.aiwg/aiwg.config'), config, { mode: 0o600 });
  await initLedgerKeyring(openEffectLedger({ projectDir: workspace, scope: { tenant: 'local', project: 'second', subsystem: 'custom' },
    writer: 'fixture', keyProvider: staticKeyProvider(testKey('a')) }));
  return prepareAdoption(parseRegistryArgs(['--workspace', workspace, '--tenant', 'local', '--project', 'second',
    '--expected-config-digest', digest(config), '--expected-registry-digest', (await readRegistry()).digest, '--trust', 'none', '--dry-run',
    '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem', 'delivery', '--dormant',
    '--subsystem', 'custom', '--id', 'second-routine', '--kind', 'file', '--path', path, '--expected-keyid', h.routineKey.keyid]));
}
async function rebind(path: string) {
  const view = await readRegistry(), old = view.registry.projects[0];
  return prepareRebind(parseRegistryArgs(['--workspace', h.workspace, '--project-id', old.id, '--expected-record-digest', objectDigest(old),
    '--expected-registry-digest', view.digest, '--routine-ref', 'routine', '--key-path', path, '--subsystem', 'custom']));
}
it.each([['adopt', 'exact'], ['adopt', 'directory'], ['rebind', 'exact'], ['rebind', 'directory']] as const)(
  '%s refuses %s signing storage at a registered credential during planning', async (operation, location) => {
  const directory = join(h.home, 'auth'); mkdirSync(directory, { mode: 0o700 });
  const token = join(directory, 'token'); copyFileSync(h.routinePath, token); await credential(token);
  const path = location === 'exact' ? token : join(directory, 'routine.key');
  if (path !== token) copyFileSync(h.routinePath, path);
  const before = await readRegistry();
  await expect((operation === 'adopt' ? adoption : rebind)(path)).rejects.toThrow('SIGNING_KEY_CREDENTIAL_INPUT_COLLISION');
  expect((await readRegistry()).digest).toBe(before.digest);
});
it.each(['adopt', 'rebind', 'same-path-rebind'] as const)('%s rechecks a credential directory retargeted after planning', async operation => {
  const auth = join(h.home, 'auth'), link = join(h.home, 'auth-link');
  const path = operation === 'same-path-rebind' ? h.routinePath : join(h.home, 'new-signing/routine.key');
  mkdirSync(auth, { mode: 0o700 }); writeFileSync(join(auth, 'token'), 'synthetic-token', { mode: 0o600 }); symlinkSync(auth, link);
  await credential(join(link, 'token'));
  if (path !== h.routinePath) { mkdirSync(dirname(path), { mode: 0o700 }); copyFileSync(h.routinePath, path); }
  const prepared = await (operation === 'adopt' ? adoption : rebind)(path), before = await readRegistry();
  const frozen = operation !== 'adopt' ? await loadOperationProposal(operationOutput(prepared, true).planDigest!) : prepared;
  unlinkSync(link); symlinkSync(dirname(path), link);
  await expect(frozen.recheck()).rejects.toThrow('SIGNING_KEY_CREDENTIAL_INPUT_COLLISION');
  await expect(terminalOperation(frozen, { confirm: async () => {} })).rejects.toThrow('SIGNING_KEY_CREDENTIAL_INPUT_COLLISION');
  if (operation !== 'adopt') await expect(loadOperationProposal(objectDigest(prepared.plan))).rejects.toThrow('SIGNING_KEY_CREDENTIAL_INPUT_COLLISION');
  expect((await readRegistry()).digest).toBe(before.digest);
});
