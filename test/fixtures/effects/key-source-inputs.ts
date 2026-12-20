// Synthetic source descriptors and real fake-child execution for offline source tests.
import { createPrivateKey } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { vi } from 'vitest';
import { LedgerSigningKey } from '../../../src/effects/keys.js';
import { runSourceCommand } from '../../../src/effects/key-source-process.js';
import type { KeySourceInputs, ExportedSource } from '../../../src/effects/key-sources.js';
export const secret = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, 42)]).toString('base64');
export const publicSpkiDer = new LedgerSigningKey(createPrivateKey({ key: Buffer.from(secret, 'base64'), type: 'pkcs8', format: 'der' })).publicKey;
export const base = { id: 'source-test', publicSpkiDer, interaction: 'none' as const, qualification: null, escrowLocations: [], encoding: 'pkcs8-base64' as const };
export function manager(kind: 'onepassword' | 'bitwarden'): ExportedSource {
  return kind === 'onepassword' ? { ...base, kind, toolRef: 'op', configDir: '/private/op', accountId: 'signing-account',
    vaultId: 'signing-vault', itemId: 'signing-item', fieldId: 'private-key', session: { mode: 'service-account', inputRef: 'op-token' }, dedicatedSigningVault: true }
    : { ...base, kind, toolRef: 'bw', stateDir: '/private/bw', server: 'https://bw.example', userId: '11111111-1111-4111-8111-111111111111', itemId: '22222222-2222-4222-8222-222222222222',
      sessionInputRef: 'bw-session', dedicatedSigningAccount: true, field: 'password' };
}
export function inputs(mode?: string): KeySourceInputs {
  return { env: {}, environment: { SOURCE_FIXTURE_MODE: mode }, qualify: vi.fn(async () => {}), preflight: vi.fn(async () => {}),
    readCa: vi.fn(async () => Buffer.alloc(0)), readInput: vi.fn(async () => 'synthetic-session-canary'), toolPath: () => '/fixed/fake-source',
    withStateLock: vi.fn(async (_path, _signal, work) => work()),
    run: vi.fn(command => runSourceCommand({ ...command, executable: process.execPath,
      args: [fileURLToPath(new URL('./source-manager.mjs', import.meta.url)), ...command.args] })) };
}
