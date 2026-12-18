// A 2026.12.6-shaped project keeps its byte-identical ledger and eligible v2 approvals after adoption.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { testKey } from '../helpers.js';
import { authorizationRoot, installAuthorizationRoot } from '../../../fixtures/effects/authorization-trust.js';
import { grantFixture } from '../../../fixtures/effects/build-grant-fixtures.js';
import { recordAuthorizationGrant, readAuthorizationGrants } from '../../../../src/effects/authorization-store.js';
import { openEffectLedger, initLedgerKeyring } from '../../../../src/effects/ledger.js';
import { staticKeyProvider, LedgerSigningKey } from '../../../../src/effects/keys.js';
import { effectSession, openLedger } from '../../../../src/effects/host.js';
import { registryKeysCommand } from '../../../../src/cli/handlers/effect-registry.js';
import { byteDigest } from '../../../../src/effects/host-registry/inventory.js';
import type { AuthorizationGrantV2 } from '../../../../src/effects/authorization-grant.js';
let home: string, workspace: string, restore: () => void;
beforeEach(() => {
  home = fs.mkdtempSync(join(tmpdir(), 'registry-upgrade-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg'));
  workspace = join(home, 'legacy-project'); fs.mkdirSync(join(workspace, '.aiwg'), { recursive: true, mode: 0o700 });
});
afterEach(() => { vi.unstubAllEnvs(); restore(); fs.rmSync(home, { recursive: true, force: true }); });
function ledgerBytes(path: string): Record<string, string> {
  return Object.fromEntries(fs.readdirSync(path, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => {
    const file = join(entry.parentPath, entry.name); return [file, byteDigest(fs.readFileSync(file))];
  }));
}
describe('unchanged valid-root upgrade', () => {
  it('binds the old key/root/tuples without rewriting keys, configs, ledgers or grants', async () => {
    const now = new Date().toISOString(), privateKey = testKey('a'), key = new LedgerSigningKey(privateKey);
    const path = join(home, 'legacy-key');
    fs.writeFileSync(path, privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'), { mode: 0o600 });
    const config = Buffer.from(JSON.stringify({ effects: { tenant: 'local', project: 'fixture', keyProvider: { type: 'file', path } } }, null, 2) + '\n');
    fs.writeFileSync(join(workspace, '.aiwg/aiwg.config'), config, { mode: 0o600 });
    const installed = await installAuthorizationRoot(workspace, authorizationRoot(), now);
    const legacy = openEffectLedger({ projectDir: workspace, scope: { tenant: 'local', project: 'fixture', subsystem: 'custom' }, writer: 'legacy', keyProvider: staticKeyProvider(privateKey) });
    const grant: AuthorizationGrantV2 = { ...grantFixture(), apiVersion: 'authorization-grant.aiwg.io/v2', tier: 'standard', grantId: 'legacy-upgrade',
      createdAt: now, expiresAt: new Date(Date.parse(now) + 3600000).toISOString(), keyId: key.keyid, signer: { keyId: key.keyid, principal: 'operator@example.test' }, delegationRef: 'operator-standard',
      constraints: { ...grantFixture().constraints, conditions: [] }, scope: { categories: ['repo.read'], targets: ['repo:fixture', `workspace:${workspace}`], resources: ['docs/**'], environments: ['local'], verbs: ['read'] } };
    await initLedgerKeyring(legacy);
    await recordAuthorizationGrant(legacy, grant);
    expect((await readAuthorizationGrants(legacy)).grants).toHaveLength(1);
    const before = ledgerBytes(join(workspace, '.aiwg/effects'));
    const root = fs.readFileSync(installed.rootFile), state = fs.readFileSync(installed.stateFile), secretBefore = fs.readFileSync(path);
    const args = ['keys', 'adopt', '--workspace', workspace, '--tenant', 'local', '--project', 'fixture', '--expected-config-digest', byteDigest(config), '--expected-registry-digest', 'absent',
      '--trust', 'existing', '--trust-root', installed.rootFile, '--trust-state', installed.stateFile, '--expected-root-sha256', byteDigest(root).slice(7), '--expected-root-version', '1',
      '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem', 'delivery', '--dormant', '--subsystem', 'custom', '--id', 'legacy-custom', '--kind', 'file', '--path', path,
      '--expected-keyid', key.keyid, '--interactive', '--format', 'json'];
    const result = await registryKeysCommand({ cwd: workspace, args } as any, {}, { confirm: async () => {} });
    expect(result?.exitCode, result?.message).toBe(0);
    expect(JSON.parse(result!.message!)).toMatchObject({ earlierApprovalsPreserved: true, reapprovalRequired: [], approvalPolicy: 'legacy-bound' });
    const read = await readAuthorizationGrants(openLedger(await effectSession(workspace, 'custom')));
    expect(read.failures).toEqual([]); expect(read.rejected ?? []).toEqual([]); expect(read.grants.map(entry => entry.grant.grantId)).toEqual(['legacy-upgrade']);
    expect(ledgerBytes(join(workspace, '.aiwg/effects'))).toEqual(before);
    expect(fs.readFileSync(installed.rootFile)).toEqual(root); expect(fs.readFileSync(installed.stateFile)).toEqual(state);
    expect(fs.readFileSync(path)).toEqual(secretBefore); expect(fs.readFileSync(join(workspace, '.aiwg/aiwg.config'))).toEqual(config);
  });
});
