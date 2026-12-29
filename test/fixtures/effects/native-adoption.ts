// Adopt a synthetic legacy key through the public lifecycle, substituting only native OS seams.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registryKeysCommand } from '../../../src/cli/handlers/effect-registry.js';
import { readRegistry } from '../../../src/effects/host-registry/store.mjs';
import { digest } from '../../../src/effects/host-registry/files.mjs';
import { LedgerSigningKey, staticKeyProvider } from '../../../src/effects/keys.js';
import { initLedgerKeyring, openEffectLedger } from '../../../src/effects/ledger.js';
import { testKey } from '../../unit/effects/helpers.js';
import type { publicRegistrationFixture } from './public-registration.js';

export const nativeToolRecord = { id: 'os-secret-tool', path: '/usr/bin/secret-tool', digest: `sha256:${'1'.repeat(64)}`,
  version: 'os-native-v2', ownerUid: 0, mode: 0o755, dependencies: [] };
export const nativeInput = (id = 'role') => ({ id, kind: 'native' as const, service: 'aiwg.effect-signing.inputs' as const,
  account: `input/${id}`, toolRef: nativeToolRecord.id });
export async function nativeAdoption(h: Awaited<ReturnType<typeof publicRegistrationFixture>>) {
  const workspace = join(h.home, 'native-workspace'); mkdirSync(join(workspace, '.aiwg'), { recursive: true, mode: 0o700 });
  const config = Buffer.from(JSON.stringify({ effects: { tenant: 'local', project: 'native',
    keyProvider: { type: 'credential-store', service: nativeInput().service, account: nativeInput().account } } }));
  writeFileSync(join(workspace, '.aiwg/aiwg.config'), config, { mode: 0o600 });
  await initLedgerKeyring(openEffectLedger({ projectDir: workspace, scope: { tenant: 'local', project: 'native', subsystem: 'custom' },
    writer: 'fixture', keyProvider: staticKeyProvider(testKey('a')) }));
  const args = ['--workspace', workspace, '--tenant', 'local', '--project', 'native', '--expected-config-digest', digest(config),
    '--expected-registry-digest', (await readRegistry()).digest, '--trust', 'none',
    '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem', 'delivery', '--dormant',
    '--subsystem', 'custom', '--id', 'native-key', '--kind', 'keychain', '--service', nativeInput().service,
    '--account', nativeInput().account, '--expected-keyid', h.routineKey.keyid];
  const adopt = async (mode = '--interactive') => {
    const result = await registryKeysCommand({ args: ['keys', 'adopt', ...args, mode, '--json'], cwd: workspace } as any, {},
      { confirm: async () => {}, loadSource: async () => new LedgerSigningKey(testKey('a')) });
    return { exitCode: result!.exitCode!, body: JSON.parse(result!.message!) };
  };
  return { workspace, args, adopt };
}
