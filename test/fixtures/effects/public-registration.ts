// Start from an absent registry using public adoption and registration handlers in an isolated account.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import { registryKeysCommand } from '../../../src/cli/handlers/effect-registry.js';
import { readRegistry } from '../../../src/effects/host-registry/store.mjs';
import { digest } from '../../../src/effects/host-registry/files.mjs';
import { LedgerSigningKey, staticKeyProvider } from '../../../src/effects/keys.js';
import { initLedgerKeyring, openEffectLedger } from '../../../src/effects/ledger.js';
import { authorizationRoot, installAuthorizationRoot } from './authorization-trust.js';
import { testKey } from '../../unit/effects/helpers.js';

export async function publicRegistrationFixture(onHome: (home: string) => void = () => {}) {
  const home = mkdtempSync(join(tmpdir(), 'public-key-registration-'));
  const restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  onHome(home);
  const workspace = join(home, 'workspace'); mkdirSync(join(workspace, '.aiwg'), { recursive: true, mode: 0o700 });
  const routineKey = new LedgerSigningKey(testKey('a')), approvalKey = new LedgerSigningKey(testKey('approval'));
  const keyDirectory = join(home, 'signing-keys'); mkdirSync(keyDirectory, { mode: 0o700 });
  const routinePath = join(keyDirectory, 'routine.key'), approvalPath = join(keyDirectory, 'approval.key');
  for (const [path, label] of [[routinePath, 'a'], [approvalPath, 'approval']]) {
    writeFileSync(path, testKey(label).export({ type: 'pkcs8', format: 'der' }).toString('base64'), { mode: 0o600 });
  }
  const configPath = join(workspace, '.aiwg/aiwg.config');
  const config = Buffer.from(JSON.stringify({ effects: { tenant: 'local', project: 'fixture', keyProvider: { type: 'file', path: routinePath } } }));
  writeFileSync(configPath, config, { mode: 0o600 });
  const ledger = openEffectLedger({ projectDir: workspace, scope: { tenant: 'local', project: 'fixture', subsystem: 'custom' }, writer: 'cli', keyProvider: staticKeyProvider(testKey('a')) });
  await initLedgerKeyring(ledger);
  const root = await installAuthorizationRoot(workspace, authorizationRoot(['standard'], 'approval'), new Date().toISOString());
  const run = async (args: string[]) => {
    const result = await registryKeysCommand({ args: ['keys', ...args, '--json'], cwd: workspace } as any, {}, { confirm: async () => {} });
    return { exitCode: result!.exitCode!, body: JSON.parse(result!.message!) };
  };
  const adopted = await run(['adopt', '--workspace', workspace, '--tenant', 'local', '--project', 'fixture',
    '--expected-config-digest', digest(config), '--expected-registry-digest', 'absent', '--trust', 'existing',
    '--trust-root', root.rootFile, '--trust-state', root.stateFile,
    '--expected-root-sha256', root.state().rootSha256, '--expected-root-version', '1',
    '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem', 'delivery', '--dormant',
    '--subsystem', 'custom', '--id', 'routine', '--kind', 'file', '--path', routinePath, '--expected-keyid', routineKey.keyid, '--interactive']);
  if (adopted.exitCode) { restore(); rmSync(home, { recursive: true, force: true }); throw new Error(JSON.stringify(adopted.body)); }
  const recordFile = (name: string, value: unknown) => {
    const file = join(home, name + '.json'); writeFileSync(file, JSON.stringify(value), { mode: 0o600 }); return file;
  };
  const register = async (kind: string, value: unknown, mode = '--interactive') => run(['register', '--workspace', workspace,
    '--record-kind', kind, '--record-file', recordFile(kind, value), '--expected-registry-digest', (await readRegistry()).digest, mode]);
  const approval = () => ({ id: 'approval', kind: 'file' as const, path: approvalPath, encoding: 'legacy-auto' as const, access: 'read-only' as const,
    publicSpkiDer: approvalKey.publicKey, interaction: 'none' as const, qualification: null, escrowLocations: [] });
  return { home, workspace, configPath, routinePath, approvalPath, routineKey, approvalKey, run, register, recordFile, approval,
    cleanup: () => { restore(); rmSync(home, { recursive: true, force: true }); } };
}
