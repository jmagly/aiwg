// Synthetic never-adopted pair and pinned N+1, isolated from the operator account.
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';
import { authorizationRoot, signedRoot } from './authorization-trust.js';
import { testKey } from '../../unit/effects/helpers.js';
import { LedgerSigningKey, staticKeyProvider } from '../../../src/effects/keys.js';
import { openEffectLedger, initLedgerKeyring } from '../../../src/effects/ledger.js';
import { bootstrapTrustRoot, canonicalJson, sha256 } from '../../../src/security/artifact-trust.js';
import { byteDigest } from '../../../src/effects/host-registry/inventory.js';
import { parseRegistryArgs } from '../../../src/effects/host-registry/arguments.js';
import { prepareAdoption } from '../../../src/effects/host-registry/adopt.js';
export async function nextAdoptionFixture() {
  const home = fs.mkdtempSync(join(tmpdir(), 'next-adoption-'));
  const restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  const workspace = join(home, 'workspace'), keyPath = join(home, 'legacy-key');
  fs.mkdirSync(join(workspace, '.aiwg/security'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyPath, testKey('a').export({ type: 'pkcs8', format: 'der' }).toString('base64'), { mode: 0o600 });
  const configPath = join(workspace, '.aiwg/aiwg.config');
  fs.writeFileSync(configPath, JSON.stringify({ effects: { tenant: 'local', project: 'fixture', keyProvider: { type: 'file', path: keyPath } } }), { mode: 0o600 });
  const key = new LedgerSigningKey(testKey('a'));
  await initLedgerKeyring(openEffectLedger({ projectDir: workspace, scope: { tenant: 'local', project: 'fixture', subsystem: 'custom' }, writer: 'legacy', keyProvider: staticKeyProvider(testKey('a')) }));
  const rootPath = join(workspace, '.aiwg/security/artifact-trust-root.json'), statePath = join(workspace, '.aiwg/security/artifact-trust-state.json');
  const old = authorizationRoot(['standard', 'administrative']);
  old.signed.delegations[0].authorizationScope!.tiers = ['standard'];
  old.signed.delegations[0].authorizationScope!.resources = ['docs/guide'];
  old.signed.delegations.push({ ...structuredClone(old.signed.delegations[0]), id: 'unchanged' });
  const previous = signedRoot(old), state = Buffer.from(canonicalJson(bootstrapTrustRoot(previous, sha256(previous)).state));
  fs.writeFileSync(rootPath, previous, { mode: 0o600 }); fs.writeFileSync(statePath, state, { mode: 0o600 });
  const next = structuredClone(old); next.signed.version++;
  next.signed.issuedAt = new Date(Date.now() - 1000).toISOString();
  const file = join(home, 'next-root.json');
  const args = ['--workspace', workspace, '--tenant', 'local', '--project', 'fixture', '--expected-config-digest', byteDigest(fs.readFileSync(configPath)), '--expected-registry-digest', 'absent',
    '--trust', 'existing', '--trust-root', rootPath, '--trust-state', statePath, '--expected-root-sha256', sha256(previous), '--expected-root-version', '1',
    '--next-root', file, '--expected-next-root-sha256', '', '--interactive',
    '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem', 'delivery', '--dormant',
    '--subsystem', 'custom', '--id', 'legacy-custom', '--kind', 'file', '--path', keyPath, '--expected-keyid', key.keyid];
  const save = () => { const bytes = signedRoot(next); fs.writeFileSync(file, bytes, { mode: 0o600 }); args[args.indexOf('--expected-next-root-sha256') + 1] = sha256(bytes); return bytes; };
  save();
  return { home, workspace, key, rootPath, statePath, previous, state, old, next, file, args, save,
    prepare: () => prepareAdoption(parseRegistryArgs(args)),
    cleanup: () => { restore(); fs.rmSync(home, { recursive: true, force: true }); } };
}
