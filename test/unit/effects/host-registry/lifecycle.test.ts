// Lifecycle tests use only temporary account contexts and generated synthetic keys.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEffectHandler } from '../../../../src/cli/handlers/effect.js';
import { registryKeysCommand } from '../../../../src/cli/handlers/effect-registry.js';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { parseRegistryArgs } from '../../../../src/effects/host-registry/arguments.js';
import { prepareAdoption } from '../../../../src/effects/host-registry/adopt.js';
import { effectSession, keyProvider, signerProvider } from '../../../../src/effects/host.js';
import * as inventory from '../../../../src/effects/host-registry/inventory.js';
import { generateLedgerKeySecret, LedgerSigningKey, parseLedgerPrivateKey } from '../../../../src/effects/keys.js';
import { byteDigest } from '../../../../src/effects/host-registry/inventory.js';
import { objectDigest } from '../../../../src/effects/host-registry/operation.js';
import { readRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { IDENTITY_KINDS, realVolumeKind } from '../../../helpers/real-volume-kind.mjs';
let home: string, workspace: string, restore: () => void, key: LedgerSigningKey, args: string[];
const ctx = (args: string[]) => ({ args: ['keys', ...args], cwd: workspace } as any);
beforeEach(() => {
  home = fs.mkdtempSync(join(tmpdir(), 'lifecycle-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg'));
  workspace = join(home, 'project'); fs.mkdirSync(join(workspace, '.aiwg'), { recursive: true, mode: 0o700 });
  const secret = generateLedgerKeySecret(), path = join(home, 'signing-key');
  fs.writeFileSync(path, secret, { mode: 0o600 }); key = new LedgerSigningKey(parseLedgerPrivateKey(secret));
  const config = Buffer.from(JSON.stringify({ effects: { tenant: 'local', project: 'fixture', keyProvider: { type: 'file', path } } }));
  fs.writeFileSync(join(workspace, '.aiwg/aiwg.config'), config, { mode: 0o600 });
  args = ['adopt', '--workspace', workspace, '--tenant', 'local', '--project', 'fixture', '--expected-config-digest', byteDigest(config),
    '--expected-registry-digest', 'absent', '--trust', 'none', '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant',
    '--subsystem', 'delivery', '--dormant', '--subsystem', 'custom', '--id', 'fixture-custom', '--kind', 'file', '--path', path, '--confirm-loaded-key', '--interactive'];
});
afterEach(() => { vi.unstubAllEnvs(); restore(); fs.rmSync(home, { recursive: true, force: true }); });
const consent = { confirm: async () => {} };
async function adopt() { const result = await registryKeysCommand(ctx([...args, '--format', 'json']), {}, consent); expect(result?.exitCode, result?.message).toBe(0); return result; }
describe('registry lifecycle production paths in an isolated account', () => {
  it('dry-run inventories all four groups without loading a private key or creating registry state', async () => {
    const before = fs.readFileSync(join(home, 'signing-key'));
    const prepared = await prepareAdoption(parseRegistryArgs([...args.slice(1), '--dry-run']));
    expect(prepared.project.dormantSubsystems).toEqual(['review', 'job', 'delivery']);
    expect(fs.existsSync(join(home, '.config'))).toBe(false);
    expect(fs.readFileSync(join(home, 'signing-key'))).toEqual(before);
  });
  it('headless adoption refuses before reading any private key', async () => {
    fs.unlinkSync(join(home, 'signing-key'));
    const result = await registryKeysCommand(ctx(args.filter(flag => flag !== '--interactive')));
    expect(result?.exitCode).toBe(2);
    expect(result?.message).toContain('FOREGROUND_TERMINAL_REQUIRED');
    expect(fs.existsSync(join(home, '.config'))).toBe(false);
  });
  it('adopts a no-ring key, then explicit init and signing use the accepted host identity', async () => {
    await adopt();
    const view = await readRegistry();
    expect(view.registry.projects[0].approvalPolicy).toBe('legacy-bound');
    expect(view.registry.providers[0].publicSpkiDer).toBe(key.publicKey);
    await expect(keyProvider(await effectSession(workspace, 'custom')).load()).rejects.toThrow('EXPLICIT_INIT_REQUIRED');
    const initialized = await registryKeysCommand(ctx(['init', '--workspace', workspace, '--subsystem', 'custom', '--expected-registry-digest', view.digest, '--interactive']), {}, consent);
    expect(initialized?.exitCode, initialized?.message).toBe(0);
    expect((await keyProvider(await effectSession(workspace, 'custom')).load()).keyid).toBe(key.keyid);
  });
  it('refuses a wrong backend SPKI before reading a keyring', async () => {
    await adopt();
    const ring = vi.spyOn(inventory, 'publicRing');
    fs.writeFileSync(join(home, 'signing-key'), generateLedgerKeySecret(), { mode: 0o600 });
    try {
      await expect(signerProvider(await effectSession(workspace, 'custom')).load()).rejects.toThrow('HOST_PROVIDER_KEY_MISMATCH');
      expect(ring).not.toHaveBeenCalled();
      expect(fs.existsSync(join(workspace, '.aiwg/effects/custom/keyring.json'))).toBe(false);
    } finally { ring.mockRestore(); }
  });
  it('cross-checks the loaded routine key against the live ring after source pin validation', async () => {
    await adopt(); const view = await readRegistry();
    const initialized = await registryKeysCommand(ctx(['init', '--workspace', workspace, '--subsystem', 'custom', '--expected-registry-digest', view.digest, '--interactive']), {}, consent);
    expect(initialized?.exitCode, initialized?.message).toBe(0);
    const real = inventory.publicRing;
    const other = new LedgerSigningKey(parseLedgerPrivateKey(generateLedgerKeySecret()));
    const ring = vi.spyOn(inventory, 'publicRing').mockImplementation(session => {
      const current = real(session)!;
      return { ...current, key: { ...current.key, keyid: other.keyid, publicKey: other.publicKey } };
    });
    try { await expect(signerProvider(await effectSession(workspace, 'custom')).load()).rejects.toThrow('HOST_PROVIDER_KEY_MISMATCH'); }
    finally { ring.mockRestore(); }
  });
  it('append, status, verification and explicit probe never initialize genesis', async () => {
    await adopt();
    const handler = createEffectHandler();
    for (const args of [
      ['intent', '--kind', 'x.fixture.test', '--target', 'x-test:one', '--payload-digest', `sha256:${'a'.repeat(64)}`],
      ['keys', 'status'], ['verify'], ['keys', 'status', '--probe', '--interactive'],
    ]) {
      await handler.execute({ cwd: workspace, args: [...args, '--subsystem', 'custom', '--format', 'json'] } as any);
      expect(fs.existsSync(join(workspace, '.aiwg/effects/custom/keyring.json'))).toBe(false);
    }
  });
  it('unregistered signing prints the filled all-group adopt command before private access or writes', async () => {
    fs.unlinkSync(join(home, 'signing-key'));
    const handler = createEffectHandler();
    const result = await handler.execute({ cwd: workspace, args: ['intent', '--subsystem', 'custom', '--kind', 'x.fixture.test', '--target', 'x-test:one', '--payload-digest', `sha256:${'a'.repeat(64)}`, '--format', 'text'] } as any);
    expect(result.exitCode, result.message).toBe(2);
    expect(result.message).toContain('This project sets its own signing key location');
    expect(result.message).toContain('--confirm-loaded-key');
    expect(result.message).toContain('Signing stopped before reading the key.');
    expect(fs.existsSync(join(workspace, '.aiwg/effects'))).toBe(false);
  });
  it('saved initialization rechecks the actual private source before creating genesis', async () => {
    await adopt(); const view = await readRegistry();
    const { prepareInit } = await import('../../../../src/effects/host-registry/init.js');
    const { operationOutput } = await import('../../../../src/effects/host-registry/operation.js');
    const { loadOperationProposal } = await import('../../../../src/effects/host-registry/proposal.js');
    const prepared = await prepareInit(parseRegistryArgs(['--workspace', workspace, '--subsystem', 'custom', '--expected-registry-digest', view.digest]));
    const preview = operationOutput(prepared, true);
    fs.writeFileSync(join(home, 'signing-key'), generateLedgerKeySecret());
    const loaded = await loadOperationProposal(preview.planDigest!);
    await expect(loaded.beforeCommit!()).rejects.toThrow('ENROLLED_SOURCE_KEY_MISMATCH');
    expect(fs.existsSync(join(workspace, '.aiwg/effects/custom/keyring.json'))).toBe(false);
    expect((await readRegistry()).digest).toBe(view.digest);
  });
  it('recovery refuses changed nonpublication inputs and still permits exact precommit restoration', async () => {
    await adopt(); const view = await readRegistry(), previous = runtime.fs;
    runtime.fs = { ...previous, renameSync(from: string, to: string) {
      if (to === join(home, '.config/aiwg/security/key-registry.json')) throw new Error('synthetic init crash');
      return previous.renameSync(from, to);
    } };
    const failed = await registryKeysCommand(ctx(['init', '--workspace', workspace, '--subsystem', 'custom', '--expected-registry-digest', view.digest, '--interactive']), {}, consent);
    runtime.fs = previous; expect(failed?.exitCode).not.toBe(0);
    const journalPath = join(home, '.config/aiwg/security/transaction.json'), journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
    const configPath = join(workspace, '.aiwg/aiwg.config'), config = JSON.parse(fs.readFileSync(configPath, 'utf8')); config.changedAfterCrash = true;
    fs.writeFileSync(configPath, JSON.stringify(config));
    const retry = ['enroll', '--workspace', workspace, '--retry', '--transaction-id', journal.id, '--interactive'];
    const refused = await registryKeysCommand(ctx(retry), {}, consent);
    expect(refused?.exitCode).not.toBe(0); expect(refused?.message).toContain('RECOVERY_INPUT_CHANGED'); expect(fs.existsSync(journalPath)).toBe(true);
    const restored = await registryKeysCommand(ctx([...retry, '--restore-previous']), {}, consent);
    expect(restored?.exitCode, restored?.message).toBe(0); expect((await readRegistry()).digest).toBe(view.digest);
    expect(fs.existsSync(join(workspace, '.aiwg/effects/custom/keyring.json'))).toBe(false);
  });
  it('adopts all four existing subsystem rings in one transaction and loads a shared source only once', async () => {
    const { openEffectLedger, initLedgerKeyring } = await import('../../../../src/effects/ledger.js');
    const { staticKeyProvider } = await import('../../../../src/effects/keys.js');
    const provider = staticKeyProvider(fs.readFileSync(join(home, 'signing-key'), 'utf8'));
    const grouped: string[] = [];
    for (const subsystem of ['review', 'job', 'delivery', 'custom'] as const) {
      await initLedgerKeyring(openEffectLedger({ projectDir: workspace, scope: { tenant: 'local', project: 'fixture', subsystem }, writer: 'legacy', keyProvider: provider }));
      grouped.push('--subsystem', subsystem, '--id', `legacy-${subsystem}`, '--kind', 'file', '--path', join(home, 'signing-key'), '--expected-keyid', key.keyid);
    }
    let loads = 0;
    const result = await registryKeysCommand(ctx([...args.slice(0, args.indexOf('--subsystem')), ...grouped, '--interactive']), {}, { ...consent, loadSource: async () => { loads++; return key; } });
    expect(result?.exitCode, result?.message).toBe(0); expect(loads).toBe(1);
    expect(Object.keys((await readRegistry()).registry.projects[0].routine)).toHaveLength(4);
  });
  it('ordinary enrollment activates an explicit dormant binding without rewriting another subsystem', async () => {
    await adopt(); const before = await readRegistry(), project = before.registry.projects[0];
    const result = await registryKeysCommand(ctx(['enroll', '--workspace', workspace, '--tenant', 'local', '--project', 'fixture', '--subsystem', 'delivery', '--routine-ref', project.routine.custom!.providerRef,
      '--expected-registry-digest', before.digest, '--interactive']), {}, consent);
    expect(result?.exitCode, result?.message).toBe(0);
    const after = (await readRegistry()).registry.projects[0]; expect(after.routine.custom).toEqual(project.routine.custom);
    expect(after.routine.delivery?.providerRef).toBe(project.routine.custom!.providerRef); expect(after.approvals).toEqual(project.approvals);
    expect(after.dormantSubsystems).not.toContain('delivery'); expect(fs.existsSync(join(workspace, '.aiwg/effects/delivery/keyring.json'))).toBe(false);
  });
  it('retires by protected project ID after the workspace is gone and preserves the full immutable record', async () => {
    await adopt(); const view = await readRegistry(), project = view.registry.projects[0];
    fs.rmSync(workspace, { recursive: true });
    const result = await registryKeysCommand(ctx(['retire', '--project-id', project.id, '--expected-record-digest', objectDigest(project), '--expected-registry-digest', view.digest, '--reason', 'deleted fixture', '--interactive']), {}, consent);
    expect(result?.exitCode, result?.message).toBe(0);
    const after = await readRegistry(); expect(after.registry.projects).toHaveLength(0);
    expect(after.registry.tombstones[0]).toMatchObject({ id: project.id, retirement: { reason: 'workspace-absent' } });
    expect(JSON.parse(fs.readFileSync(join(home, '.config/aiwg/security/retired', `${objectDigest(project).slice(7)}.json`), 'utf8'))).toEqual(project);
  });
  it('ordinary unenrollment retains the full record and cannot be undone by another adopt', async () => {
    await adopt(); const before = await readRegistry(), project = before.registry.projects[0];
    const keyBefore = fs.readFileSync(join(home, 'signing-key')), configBefore = fs.readFileSync(join(workspace, '.aiwg/aiwg.config'));
    const removed = await registryKeysCommand(ctx(['unenroll', '--workspace', workspace, '--expected-registry-digest', before.digest, '--reason', 'end synthetic local authority', '--interactive']), {}, consent);
    expect(removed?.exitCode, removed?.message).toBe(0);
    const after = await readRegistry(); expect(after.registry.projects).toEqual([]);
    expect(after.registry.tombstones[0]).toMatchObject({ id: project.id, recordDigest: objectDigest(project) });
    expect(JSON.parse(fs.readFileSync(join(home, '.config/aiwg/security/retired', `${objectDigest(project).slice(7)}.json`), 'utf8'))).toEqual(project);
    const replay = [...args]; replay[replay.indexOf('--expected-registry-digest') + 1] = after.digest;
    const refused = await registryKeysCommand(ctx(replay), {}, consent); expect(refused?.message).toContain('PROJECT_RETIRED');
    expect(fs.readFileSync(join(home, 'signing-key'))).toEqual(keyBefore); expect(fs.readFileSync(join(workspace, '.aiwg/aiwg.config'))).toEqual(configBefore);
  });
  it('Windows signing refuses plainly before any source read', async () => {
    const before = runtime.platform; runtime.platform = () => 'win32';
    try { await expect(keyProvider(await effectSession(workspace, 'custom')).load()).rejects.toThrow('Signing on Windows is not supported yet.'); }
    finally { runtime.platform = before; }
  });
});

it('B1 adopt refuses a workspace identity that has a tombstone or retained history', async () => {
  await adopt(); const before = await readRegistry();
  const removed = await registryKeysCommand(ctx(['unenroll', '--workspace', workspace, '--expected-registry-digest', before.digest, '--reason', 'end authority', '--interactive']), {}, consent);
  expect(removed?.exitCode, removed?.message).toBe(0);
  const moved = join(home, 'moved-project'); fs.renameSync(workspace, moved); workspace = moved;
  const configPath = join(workspace, '.aiwg/aiwg.config'), config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  config.effects.project = 'fresh-scope'; fs.writeFileSync(configPath, JSON.stringify(config));
  const replay = [...args]; replay[replay.indexOf('--workspace') + 1] = workspace;
  replay[replay.indexOf('--project') + 1] = 'fresh-scope';
  replay[replay.indexOf('--id') + 1] = 'fresh-provider';
  replay[replay.indexOf('--expected-config-digest') + 1] = byteDigest(fs.readFileSync(configPath));
  replay[replay.indexOf('--expected-registry-digest') + 1] = (await readRegistry()).digest;
  await expect(prepareAdoption(parseRegistryArgs(replay.slice(1)))).rejects.toThrow('PROJECT_RETIRED');
  expect((await readRegistry()).registry.projects).toEqual([]);
});
it('N1 retires a moved directory while its identity tombstone still refuses re-adoption', async () => {
  await adopt(); const view = await readRegistry(), project = view.registry.projects[0];
  fs.renameSync(workspace, join(home, 'moved'));
  const { observeRetirement } = await import('../../../../src/effects/host-registry/retirement.js');
  expect(observeRetirement(project)).toBe('workspace-absent');
  const retired = await registryKeysCommand(ctx(['retire', '--project-id', project.id, '--expected-record-digest', objectDigest(project), '--expected-registry-digest', view.digest, '--reason', 'moved without rebind', '--interactive']), {}, consent);
  expect(retired!.exitCode, retired!.message).toBe(0);
  workspace = join(home, 'moved'); args[args.indexOf('--workspace') + 1] = workspace;
  args[args.indexOf('--expected-registry-digest') + 1] = (await readRegistry()).digest;
  await expect(prepareAdoption(parseRegistryArgs(args.slice(1)))).rejects.toThrow('PROJECT_RETIRED');
});
it('N1 retirement handles missing parents without a volume walk', async () => {
  const outer = join(home, 'outer'); fs.mkdirSync(outer); const nested = join(outer, 'project');
  fs.renameSync(workspace, nested); workspace = nested;
  args[args.indexOf('--workspace') + 1] = nested;
  await adopt(); const view = await readRegistry(), project = view.registry.projects[0]; fs.rmSync(outer, { recursive: true });
  const { observeRetirement } = await import('../../../../src/effects/host-registry/retirement.js');
  expect(observeRetirement(project)).toBe('workspace-absent');
});
it('B8 dry-run review omits provider coordinates and legacy selectors', async () => {
  const result = await registryKeysCommand(ctx([...args, '--dry-run', '--format', 'json']), {}, consent);
  expect(result?.exitCode, result?.message).toBe(0);
  const review = JSON.parse(result!.message!).review;
  expect(JSON.stringify(review.providers)).not.toMatch(/"(?:path|service|account|legacySelector)"/);
  expect(JSON.stringify(review.project.routine)).not.toContain('legacySelector');
});
it('E6 preflight rejects registry generation changes after loading the key', async () => {
  await adopt();
  const view = await readRegistry();
  const initialized = await registryKeysCommand(ctx(['init', '--workspace', workspace, '--subsystem', 'custom', '--expected-registry-digest', view.digest, '--interactive']), {}, consent);
  expect(initialized?.exitCode, initialized?.message).toBe(0);
  const provider = keyProvider(await effectSession(workspace, 'custom')); await provider.load();
  const file = join(home, '.config/aiwg/security/key-registry.json'), value = JSON.parse(fs.readFileSync(file, 'utf8'));
  value.revision++; fs.writeFileSync(file, JSON.stringify(value));
  await expect(provider.preflight!()).rejects.toThrow('HOST_REGISTRY_CHANGED');
});
it('E4 CLI subprocess signs through registry selection and refuses an edited selector', async () => {
  await adopt(); const view = await readRegistry();
  const initialized = await registryKeysCommand(ctx(['init', '--workspace', workspace, '--subsystem', 'custom', '--expected-registry-digest', view.digest, '--interactive']), {}, consent);
  expect(initialized?.exitCode, initialized?.message).toBe(0);
  const { spawnSync } = await import('node:child_process');
  const { accountCliArgs } = await import('../../../helpers/cli-test-account.mjs');
  const fixture = join(home, 'cli-account.json');
  fs.writeFileSync(fixture, JSON.stringify({ home, uid: process.getuid(), seed: 'a'.repeat(64), registrySelection: true,
    platformPaths: { runtimeDirectory: join(home, 'run'), keychain: join(home, 'Library/Keychains/login.keychain-db') } }), { mode: 0o600 });
  const cli = ['effect', 'intent', '--subsystem', 'custom', '--kind', 'file.digest', '--target', 'file:fixture@sha256:' + 'a'.repeat(64), '--payload-digest', 'sha256:' + 'a'.repeat(64), '--format', 'json'];
  const run = () => spawnSync(process.execPath, accountCliArgs(fixture, cli), { cwd: workspace, encoding: 'utf8', env: { ...process.env, AIWG_CONFIG: join(home, '.config/aiwg') }, timeout: 20000 });
  const signed = run(); expect(signed.status, signed.stdout + signed.stderr).toBe(0);
  const file = join(workspace, '.aiwg/aiwg.config'), config = JSON.parse(fs.readFileSync(file, 'utf8'));
  config.effects.keyProvider.path = join(home, 'unregistered-key'); fs.writeFileSync(file, JSON.stringify(config));
  const refused = run(); expect(refused.status).not.toBe(0); expect(refused.stdout + refused.stderr).toContain('HOST_SELECTOR_REBIND_REQUIRED');
}, 30000);
it('N1 uses real volume identification and treats replaced identities and missing paths as dead', async () => {
  const { directoryIdentity } = await import('../../../../src/effects/host-registry/identity.mjs');
  const { identityIsReachable } = await import('../../../../src/effects/host-registry/retirement-identity.js');
  const previous = runtime.volume; runtime.volume = undefined;
  try {
    // Container CI roots are overlayfs, which the product refuses; hosts must produce a real identity.
    const kind = realVolumeKind(workspace);
    if (kind === 'overlay') { expect(() => directoryIdentity(workspace)).toThrow('FS_OVERLAY_UNSUPPORTED'); return; }
    expect(IDENTITY_KINDS).toContain(kind);
    const identity = directoryIdentity(workspace); expect(identityIsReachable(identity)).toBe(true);
    fs.renameSync(workspace, join(home, 'still-alive')); fs.mkdirSync(workspace);
    expect(identityIsReachable(identity)).toBe(false);
    fs.rmdirSync(workspace); expect(identityIsReachable(identity)).toBe(false);
  } finally { runtime.volume = previous; }
});
it('N2 ignores deleted siblings and retains live siblings across accepted root versions', async () => {
  const { retirementSiblings } = await import('../../../../src/effects/host-registry/retirement-authority.js');
  const { directoryIdentity } = await import('../../../../src/effects/host-registry/identity.mjs');
  const { authorizationRoot, signedRoot } = await import('../../../fixtures/effects/authorization-trust.js');
  const { sha256 } = await import('../../../../src/security/artifact-trust.js');
  const { initializeSecurityDirectory } = await import('../../../../src/effects/host-registry/initialize.mjs');
  const paths = initializeSecurityDirectory({}); fs.mkdirSync(join(paths.security, 'roots'), { mode: 0o700 });
  const old = signedRoot(authorizationRoot()), nextRoot = authorizationRoot(); nextRoot.signed.version = 2;
  const next = signedRoot(nextRoot);
  for (const bytes of [old, next]) fs.writeFileSync(join(paths.security, 'roots', `${sha256(bytes)}.json`), bytes, { mode: 0o600 });
  await adopt(); const view = await readRegistry(), project = view.registry.projects[0]; project.acceptedRoot = { version: 1, rootSha256: sha256(old) };
  const siblingPath = join(home, 'sibling'); fs.mkdirSync(siblingPath);
  const sibling = { ...project, id: 'sibling', workspace: directoryIdentity(siblingPath), acceptedRoot: { version: 2, rootSha256: sha256(next) } };
  view.registry.projects.push(sibling);
  fs.rmSync(workspace, { recursive: true });
  expect(retirementSiblings(project, view.registry).map(p => p.id)).toEqual(['sibling']);
  const { refuseDeadConsumers } = await import('../../../../src/effects/host-registry/dead-consumers.js');
  expect(() => refuseDeadConsumers([project], view.digest, view.registry)).toThrow(/--authorization-project-id.*sibling/);
  const { accountPaths } = await import('../../../../src/effects/host-registry/files.mjs');
  const { canonicalJson } = await import('../../../../src/security/artifact-trust.js');
  fs.writeFileSync(accountPaths().registry, canonicalJson(view.registry), { mode: 0o600 });
  const live = await readRegistry();
  const refused = await registryKeysCommand(ctx(['retire', '--project-id', project.id, '--expected-record-digest', objectDigest(project), '--expected-registry-digest', live.digest, '--reason', 'newer live sibling', '--interactive']), {}, consent);
  expect(refused!.message).toContain('ADMINISTRATIVE_GRANT_REQUIRED'); expect((await readRegistry()).digest).toBe(live.digest);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(nextRoot.signed.expiresAt));
  try {
    expect(retirementSiblings(project, view.registry)).toEqual([]);
    expect(() => refuseDeadConsumers([project], view.digest, view.registry)).toThrow('--interactive');
    expect(() => refuseDeadConsumers([project], view.digest, view.registry)).toThrow('No sibling authority survives');
    try { refuseDeadConsumers([project], view.digest, view.registry); } catch (error) {
      expect(String(error)).not.toContain('--authorization-project-id');
    }
    expect(fs.existsSync(siblingPath)).toBe(true);
  } finally { clock.mockRestore(); }
  fs.rmdirSync(siblingPath);
  expect(retirementSiblings(project, view.registry)).toEqual([]); expect(retirementSiblings(sibling, view.registry)).toEqual([]);
  fs.writeFileSync(accountPaths().registry, canonicalJson(view.registry), { mode: 0o600 });
  for (const id of [project.id, sibling.id]) {
    const current = await readRegistry(), dead = current.registry.projects.find(p => p.id === id)!;
    const result = await registryKeysCommand(ctx(['retire', '--project-id', id, '--expected-record-digest', objectDigest(dead), '--expected-registry-digest', current.digest, '--reason', 'deleted sibling', '--interactive']), {}, consent);
    expect(result!.exitCode, result!.message).toBe(0);
  }
  expect((await readRegistry()).registry.projects).toEqual([]);

});
