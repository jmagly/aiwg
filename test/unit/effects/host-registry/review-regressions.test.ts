// Review regressions exercise protected selection with synthetic keys and temporary account authority.
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir, userInfo } from 'node:os';
import { accountPaths } from '../../../../src/effects/host-registry/files.mjs';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { readJevRegistry } from '../../../../src/effects/host-registry/store.mjs';
import { signingPreflight } from '../../../../src/effects/host-registry/environment.mjs';
import { guardJevCredential } from '../../../../src/effects/host-registry/jev-guard.mjs';
import { withRegistryLock } from '../../../../src/effects/host-registry/lock.mjs';
import { initializeSecurityDirectory } from '../../../../src/effects/host-registry/initialize.mjs';
import { terminalConfirm, terminalOS } from '../../../../src/effects/host-registry/terminal.js';
import { createPublicState, publicStateTarget, updatePublicState } from '../../../../src/security/trust-public-state.js';
import { verificationHostContext } from '../../../../src/security/trust-host-read.mjs';
import { directoryIdentity } from '../../../../src/effects/host-registry/identity.mjs';
import { bootstrapTrustRoot, canonicalJson, sha256 } from '../../../../src/security/artifact-trust.js';
import { authorizationRoot, signedRoot } from '../../../fixtures/effects/authorization-trust.js';
import { withReceiptIssuance, receiptRecordedAt, assertRecordClock } from '../../../../src/effects/receipt-clock.js';
import { parseRegistryArgs } from '../../../../src/effects/host-registry/arguments.js';
import { prepareAdoption } from '../../../../src/effects/host-registry/adopt.js';
import { authorizeOperation } from '../../../../src/effects/host-registry/authorize.js';
import { terminalOperation, emptyRegistry } from '../../../../src/effects/host-registry/operation.js';
import { byteDigest } from '../../../../src/effects/host-registry/inventory.js';
import { generateLedgerKeySecret, LedgerSigningKey, parseLedgerPrivateKey } from '../../../../src/effects/keys.js';
import { readExistingNativeKey } from '../../../../src/effects/registered-native.js';
import { nativeTool } from '../../../../src/effects/host-registry/native-tool.js';
import { artifactVerifyHandler } from '../../../../src/cli/handlers/artifact-verify.js';
let home: string, workspace: string, restore: () => void;
let original: typeof runtime.fs, volume: any, exec: any, platform: any;
beforeEach(() => {
  home = fs.mkdtempSync(join(tmpdir(), 's1-review-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  workspace = join(home, 'workspace'); fs.mkdirSync(join(workspace, '.aiwg/security'), { recursive: true, mode: 0o700 });
  vi.stubEnv('AIWG_CONFIG', join(home, '.config/aiwg'));
  original = runtime.fs; volume = runtime.volume; exec = runtime.exec; platform = runtime.platform;
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); runtime.fs = original; runtime.volume = volume; runtime.exec = exec; runtime.platform = platform; restore(); fs.rmSync(home, { recursive: true, force: true }); });
const coordinates = { origin: 'https://vault.example', role: 'fixture', mount: 'kv', path: 'fixture/token' };
it('A2 publishes a fully written lock and recovers a previous-boot owner before an EPERM PID probe', async () => {
  const paths = initializeSecurityDirectory({});
  const previous = runtime.fs, boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  fs.writeFileSync(paths.lock, JSON.stringify({ pid: process.pid, host: runtime.hostname(), startTime: '0', bootId: boot.replace(/^./, boot[0] === 'a' ? 'b' : 'a') }), { mode: 0o600 });
  const probe = runtime.probeProcess; runtime.probeProcess = () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); };
  let observed = false;
  runtime.fs = { ...previous, linkSync(from: string, to: string) {
    expect(JSON.parse(fs.readFileSync(from, 'utf8')).pid).toBe(process.pid); observed = true;
    return previous.linkSync(from, to);
  } };
  try { await withRegistryLock(paths, () => {}); expect(observed).toBe(true); }
  finally { runtime.probeProcess = probe; }
});
it('A3 refuses an unsupported mount at .config even with a supported home', () => {
  fs.mkdirSync(join(home, '.config')); runtime.volume = (path: string) => {
    if (path === join(home, '.config')) throw new Error('FS_TMPFS_UNSUPPORTED'); return volume(path);
  };
  expect(() => signingPreflight({})).toThrow('FS_TMPFS_UNSUPPORTED');
});
it('A6 dynamically refuses indirect access to the real account registry', async () => {
  const account = { home: userInfo().homedir, uid: process.getuid()!, platformPaths: { runtimeDirectory: '/run/user/fixture', keychain: '/unused' } };
  await expect(readJevRegistry(account)).rejects.toThrow('REAL_ACCOUNT_REGISTRY_FORBIDDEN');
});
it('E2 Jev reads never create a lock or leave state', async () => {
  const paths = initializeSecurityDirectory({}), registry = emptyRegistry(); registry.revision = 1;
  fs.writeFileSync(paths.registry, canonicalJson(registry), { mode: 0o600 });
  runtime.fs = { ...original, openSync(path: string, flags: number, ...args: any[]) {
    if (flags & fs.constants.O_CREAT) throw new Error('reader created a file'); return original.openSync(path, flags, ...args);
  } };
  expect((await readJevRegistry())!.registry.revision).toBe(1); expect(fs.existsSync(paths.lock)).toBe(false);
});
it('E3 a hidden registry in a role boundary cannot become positive absence', async () => {
  vi.stubEnv('AIWG_ROLE_BOUNDARY', 'worker'); await expect(guardJevCredential(coordinates)).rejects.toThrow('ROLE_BOUNDARY_REFUSED');
  vi.unstubAllEnvs(); runtime.fs = { ...original, lstatSync(path: string, ...args: any[]) {
    if (path === '/run/aiwg-role/boundary') return {}; return original.lstatSync(path, ...args);
  } };
  await expect(guardJevCredential(coordinates)).rejects.toThrow('ROLE_BOUNDARY_REFUSED');
});
it('B2 --trust none refuses retained negative history without a live root', async () => {
  fs.mkdirSync(join(workspace, '.aiwg/security/trust-archive')); fs.writeFileSync(join(workspace, '.aiwg/security/trust-archive/history'), 'retained');
  const bytes = Buffer.from(JSON.stringify({ effects: { tenant: 'local', project: 'fixture' } })); fs.writeFileSync(join(workspace, '.aiwg/aiwg.config'), bytes);
  const args = ['--workspace', workspace, '--tenant', 'local', '--project', 'fixture', '--expected-config-digest', byteDigest(bytes), '--expected-registry-digest', 'absent', '--trust', 'none',
    ...['review', 'job', 'delivery', 'custom'].flatMap(s => ['--subsystem', s, '--dormant'])];
  await expect(prepareAdoption(parseRegistryArgs(args))).rejects.toThrow('TRUST_NONE_RETAINED_HISTORY');
});
it('B4 refuses a forged terminal-only plan when sibling authority survives', async () => {
  const paths = initializeSecurityDirectory({}), root = signedRoot(authorizationRoot());
  fs.mkdirSync(join(paths.security, 'roots'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(join(paths.security, 'roots', `${sha256(root)}.json`), root, { mode: 0o600 });
  const project = { id: 'fixture', workspace: directoryIdentity(workspace), adminPolicy: 'grant-required', acceptedRoot: { rootSha256: sha256(root), version: 1 } };
  const sibling = { ...project, id: 'surviving-sibling' };
  const prepared = { project, view: { registry: { projects: [project, sibling] } }, plan: { operation: 'retire', projectId: project.id,
    retirementAuthorization: { method: 'terminal-only' }, retirement: { reason: 'workspace-absent' }, affectedProjects: [{ projectId: 'fixture' }] } } as any;
  const confirm = vi.fn();
  await expect(authorizeOperation(prepared, parseRegistryArgs(['--interactive']), { confirm })).rejects.toThrow('ADMINISTRATIVE_GRANT_REQUIRED');
  await expect(terminalOperation(prepared, { confirm })).rejects.toThrow('ADMINISTRATIVE_GRANT_REQUIRED');
  expect(confirm).not.toHaveBeenCalled();
});
it.each(['open', 'isatty', 'background'])('B7 terminal consent checks %s before prompting', async kind => {
  vi.spyOn(terminalOS, 'open').mockImplementation(() => { if (kind === 'open') throw new Error('no tty'); return 99; });
  vi.spyOn(terminalOS, 'close').mockImplementation(() => {});
  vi.spyOn(terminalOS, 'isatty').mockReturnValue(kind !== 'isatty');
  vi.spyOn(terminalOS, 'groups').mockReturnValue(['10', '11']);
  await expect(terminalConfirm('review', 'digest')).rejects.toThrow('FOREGROUND_TERMINAL_REQUIRED');
});
it('D1 symlinked public-state parents cannot create live state', () => {
  const alias = join(home, 'alias'); fs.symlinkSync(join(workspace, '.aiwg/security'), alias);
  const state = bootstrapTrustRoot(signedRoot(authorizationRoot()), sha256(signedRoot(authorizationRoot()))).state;
  expect(() => createPublicState(join(alias, 'state.json'), state)).toThrow('outside live trust');
  expect(fs.existsSync(join(workspace, '.aiwg/security/state.json'))).toBe(false);
  const publicFile = join(home, 'public-state.json'); createPublicState(publicFile, state);
  expect(() => createPublicState(publicFile, state)).toThrow();
});
it('D2/D4 host acceptance follows live files and capture uses the accepted-root boundary', async () => {
  const paths = initializeSecurityDirectory({}), registry: any = emptyRegistry(); registry.revision = 1;
  const root = signedRoot(authorizationRoot()), boot = bootstrapTrustRoot(root, sha256(root));
  const rootFile = join(workspace, '.aiwg/security/artifact-trust-root.json'), stateFile = join(workspace, '.aiwg/security/artifact-trust-state.json');
  fs.writeFileSync(rootFile, root); fs.writeFileSync(stateFile, canonicalJson(boot.state));
  registry.projects.push({ id: 'fixture', workspace: directoryIdentity(workspace), gitDir: null, artifactRoot: directoryIdentity(join(workspace, '.aiwg')), tenant: 'local', project: 'fixture', routine: {}, approvals: [], retiredApprovals: [], acceptedRoot: { version: 2, rootSha256: 'a'.repeat(64) }, acceptedStateDigest: null, approvalPolicy: 'legacy-bound', adminPolicy: 'terminal-or-grant', ceilingPreimages: [], formatFloors: [], archivedTrust: [], dormantSubsystems: ['review', 'job', 'delivery', 'custom'] });
  fs.writeFileSync(paths.registry, canonicalJson(registry), { mode: 0o600 });
  fs.mkdirSync(join(workspace, 'sub'));
  for (const cwd of [join(workspace, 'sub'), home]) expect(() => verificationHostContext(cwd, rootFile, stateFile, root, boot.state)).toThrow('HOST_ROOT_MISMATCH');
  const linkedRoot = join(home, 'linked-root'), linkedState = join(home, 'linked-state'); fs.linkSync(rootFile, linkedRoot); fs.linkSync(stateFile, linkedState);
  expect(() => verificationHostContext(home, linkedRoot, linkedState, root, boot.state)).toThrow('HOST_ROOT_MISMATCH');
  const { readCaptureAuthorizationTrust } = await import('../../../../src/policy/authorization-capture-trust.js');
  const { EffectLedger } = await import('../../../../src/effects/ledger.js');
  const { bindHostAcceptance } = await import('../../../../src/effects/host-registry/host-acceptance.js');
  const captureLedger = bindHostAcceptance(new EffectLedger({ projectDir: workspace, scope: { tenant: 'local', project: 'fixture', subsystem: 'custom' }, writer: 'cli' }), true);
  await expect(readCaptureAuthorizationTrust(captureLedger)).rejects.toThrow('HOST_ROOT_MISMATCH');
});
it('D3 public update previews and archives the exact overwritten bytes', () => {
  const bytes = signedRoot(authorizationRoot()), state = bootstrapTrustRoot(bytes, sha256(bytes)).state;
  const file = join(home, 'state.json'), archive = join(home, 'archive'); fs.mkdirSync(archive, { mode: 0o700 }); createPublicState(file, state);
  const before = fs.readFileSync(file), next = { ...state, trustedTime: new Date(Date.parse(state.trustedTime) + 1000).toISOString() };
  expect(updatePublicState(file, next, undefined, true).beforeDigest).toBe(byteDigest(before)); expect(fs.readFileSync(file)).toEqual(before);
  expect(() => updatePublicState(file, next, undefined, false)).toThrow('--archive-dir');
  updatePublicState(file, next, archive, false); expect(fs.readFileSync(join(archive, `${sha256(before)}-artifact-trust-state.json`))).toEqual(before);
});
it('E5 receipt issuance refuses backwards, stale and nonmonotonic signing samples', async () => {
  let at = Date.now(); const ledger = { now: () => new Date(at).toISOString() } as any;
  await withReceiptIssuance(ledger, async () => { at--; expect(() => receiptRecordedAt(ledger)).toThrow('CLOCK_INVALID'); });
  await withReceiptIssuance(ledger, async () => { at += 120001; expect(() => receiptRecordedAt(ledger)).toThrow('CLOCK_INVALID'); });
  assertRecordClock(ledger, ledger.now()); at--; expect(() => assertRecordClock(ledger, ledger.now())).toThrow('clock-invalid');
});
it('E7 production exports provide no environment-key or implicit-genesis opener', async () => {
  const exports = await import('../../../../src/effects/index.js'); expect(exports).not.toHaveProperty(['environment', 'TestKeyProvider'].join('')); expect(exports).not.toHaveProperty('openEffectLedger');
});
it('Windows public verify, unsigned help and Jev still work while signing refuses', async () => {
  runtime.platform = () => 'win32';
  expect(verificationHostContext(workspace, 'root', 'state', Buffer.alloc(0), undefined).mode).toBe('public-read-only');
  expect(await guardJevCredential(coordinates)).toBe('absent');
  expect((await artifactVerifyHandler.help!({} as any)).exitCode).toBe(0);
  expect(() => publicStateTarget(join(home, 'unsigned.json'))).not.toThrow();
  expect(() => signingPreflight({})).toThrow('Signing on Windows is not supported yet');
});
async function nativeCredentialFixture(system: 'linux' | 'darwin') {
  runtime.platform = () => system;
  for (const name of ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'DBUS_SYSTEM_BUS_ADDRESS', 'DBUS_STARTER_ADDRESS', 'DBUS_STARTER_BUS_TYPE']) vi.stubEnv(name, undefined);
  const secret = generateLedgerKeySecret(), key = new LedgerSigningKey(parseLedgerPrivateKey(secret));
  const calls: any[] = [], bus = join(home, 'run/bus'), keychain = join(home, 'Library/Keychains/login.keychain-db');
  runtime.fs = { ...original,
    realpathSync(path: string) { return /^\/(usr|lib|bin)/.test(path) ? path : original.realpathSync(path); },
    lstatSync(path: string, ...args: any[]) {
      if (/^\/(usr|lib|bin)(\/|$)/.test(path) || path === '/') return { uid: 0, mode: 0o755, isSymbolicLink: () => false };
      if (path === bus) return { uid: process.getuid(), isSymbolicLink: () => false, isSocket: () => true };
      if (path === keychain) return { uid: process.getuid(), mode: 0o600, nlink: 1, isSymbolicLink: () => false, isFile: () => true };
      return original.lstatSync(path, ...args);
    },
    statSync(path: string, ...args: any[]) { return /^\/(usr|lib|bin)/.test(path) ? { isFile: () => true, size: 10, ino: 1, dev: 1, uid: 0, mode: 0o100755 } : original.statSync(path, ...args); },
    readFileSync(path: string, ...args: any[]) { return /^\/(usr|lib|bin)/.test(path) ? Buffer.from('synthetic OS tool') : original.readFileSync(path, ...args); },
  };
  fs.mkdirSync(join(home, 'run'), { recursive: true, mode: 0o700 }); fs.mkdirSync(join(home, 'Library/Keychains'), { recursive: true, mode: 0o700 });
  runtime.accountContext.platformPaths.runtimeDirectory = join(home, 'run');
  runtime.exec = (file: string, args: string[], options: any) => {
    if (file === '/bin/ps') return 'Tue Dec 15 18:00:00 2026';
    if (file === '/bin/ls') return 'drwx------ 1 fixture fixture 0 Dec 15 00:00 fixture\n';
    calls.push({ file, args, options }); return secret;
  };
  const provider: any = { id: 'native', kind: 'keychain', service: 'effects.aiwg.io', account: 'ledger/local/fixture/custom', toolRef: nativeTool().id, encoding: 'legacy-auto', access: 'read-only', publicSpkiDer: key.publicKey, interaction: 'none', qualification: null, escrowLocations: [], ...(system === 'darwin' ? { keychainPath: keychain } : {}) };
  if (system === 'darwin') {
    await expect(readExistingNativeKey(provider, nativeTool(), {})).rejects.toMatchObject({ code: 'MACOS_SIGNING_NOT_QUALIFIED', exitCode: 2 });
    expect(calls).toEqual([]);
    return null;
  }
  expect((await readExistingNativeKey(provider, nativeTool(), {})).keyid).toBe(key.keyid);
  const { EffectLedger, initLedgerKeyring } = await import('../../../../src/effects/ledger.js');
  const { staticKeyProvider } = await import('../../../../src/effects/keys.js');
  const { confirmAdoptionKeys } = await import('../../../../src/effects/host-registry/adopt.js');
  const { commitOperation, objectDigest } = await import('../../../../src/effects/host-registry/operation.js');
  const { effectSession, keyProvider } = await import('../../../../src/effects/host.js');
  const config = Buffer.from(JSON.stringify({ effects: { tenant: 'local', project: 'fixture' } }));
  fs.writeFileSync(join(workspace, '.aiwg/aiwg.config'), config, { mode: 0o600 });
  await initLedgerKeyring(new EffectLedger({ projectDir: workspace, scope: { tenant: 'local', project: 'fixture', subsystem: 'custom' }, writer: 'legacy', keyProvider: staticKeyProvider(secret) }));
  const args = parseRegistryArgs(['--workspace', workspace, '--tenant', 'local', '--project', 'fixture', '--expected-config-digest', byteDigest(config), '--expected-registry-digest', 'absent', '--trust', 'none',
    ...['review', 'job', 'delivery'].flatMap(s => ['--subsystem', s, '--dormant']), '--subsystem', 'custom', '--id', 'native-custom', '--kind', 'keychain', '--service', provider.service, '--account', provider.account, '--expected-keyid', key.keyid, '--interactive']);
  const prepared = await prepareAdoption(args); await confirmAdoptionKeys(prepared, args, { confirm: async () => {} });
  await commitOperation(prepared, { method: 'terminal', planDigest: objectDigest(prepared.plan), receiptEffectIds: [], at: new Date().toISOString() });
  expect((await keyProvider(await effectSession(workspace, 'custom')).load()).keyid).toBe(key.keyid);
  return { key, effectSession, keyProvider };
}
it.each(['linux', 'darwin'] as const)('R3 unchanged %s tool re-pin refuses without committing', async system => {
  const fixture = await nativeCredentialFixture(system);
  if (!fixture) {
    expect(() => signingPreflight({})).toThrow('Signing on macOS is not qualified yet');
    expect(await readJevRegistry()).toBeNull();
    expect(fs.existsSync(join(home, '.config/aiwg/security'))).toBe(false);
    return;
  }
  const { registryKeysCommand } = await import('../../../../src/cli/handlers/effect-registry.js');
  const unchanged = await readJevRegistry(), confirmUnchanged = vi.fn(async () => {});
  const refused = await registryKeysCommand({ cwd: workspace, args: ['keys', 'rebind', '--repin-tool', '--interactive', '--json'] } as any, {}, { confirm: confirmUnchanged });
  expect(refused!.exitCode).toBe(2); expect(refused!.message).toContain('REPIN_TOOL_CHANGE_REQUIRED');
  expect(confirmUnchanged).not.toHaveBeenCalled(); expect((await readJevRegistry())!.digest).toBe(unchanged!.digest);
  expect(fs.existsSync(join(home, '.config/aiwg/security/transaction.json'))).toBe(false);
});
it.each(['linux', 'darwin'] as const)('E1 existing %s credential-store keys retain helper pins and load adopted legacy keys', async system => {
  const fixture = await nativeCredentialFixture(system);
  if (!fixture) {
    const { registryStatus } = await import('../../../../src/effects/host-registry/status.js');
    expect(await registryStatus(workspace)).toMatchObject({ reason: 'MACOS_SIGNING_NOT_QUALIFIED', exitCode: 2 });
    expect(await readJevRegistry()).toBeNull();
    expect(fs.existsSync(join(home, '.config/aiwg/security'))).toBe(false);
    return;
  }
  const { key, effectSession, keyProvider } = fixture;
  const { signVerifiedBytes } = await import('../../../../src/effects/keys.js');
  const signer = await keyProvider(await effectSession(workspace, 'custom')).load();
  expect(signer.keyid).toBe(key.keyid);
  expect(await signVerifiedBytes(signer, Buffer.from('adopted Linux routine signing'), key)).toMatch(/^[A-Za-z0-9+/]+=*$/);
  await signer.dispose();
  const { registryKeysCommand } = await import('../../../../src/cli/handlers/effect-registry.js');
  // N3: a helper update stops signing until an explicit ordinary terminal re-pin.
  const pinnedFs = runtime.fs;
  runtime.fs = { ...pinnedFs, readFileSync(path: string, ...args: any[]) { return /^\/(usr|lib|bin)/.test(path) ? Buffer.from('updated OS tool') : pinnedFs.readFileSync(path, ...args); } };
  await expect(keyProvider(await effectSession(workspace, 'custom')).load()).rejects.toThrow('aiwg effect keys rebind --repin-tool');
  const { registryStatus } = await import('../../../../src/effects/host-registry/status.js');
  expect((await registryStatus(workspace)).remediationArgv).toEqual(['aiwg', 'effect', 'keys', 'rebind', '--repin-tool']);
  const repin = await registryKeysCommand({ cwd: workspace, args: ['keys', 'rebind', '--repin-tool', '--interactive', '--json'] } as any, {}, { confirm: async () => {} });
  expect(repin!.exitCode, repin!.message).toBe(0);
  expect((await keyProvider(await effectSession(workspace, 'custom')).load()).keyid).toBe(key.keyid);

});
it('V2 public verify module loading stays independent of the project config writer', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const loader = fileURLToPath(new URL('../../../fixtures/providers/reject-project-config.mjs', import.meta.url));
  const build = spawnSync('npm', ['run', 'build:cli'], { cwd: fileURLToPath(new URL('../../../../', import.meta.url)), encoding: 'utf8', timeout: 120000 });
  expect(build.status, build.stdout + build.stderr).toBe(0);
  const target = new URL('../../../../dist/src/cli/handlers/artifact-verify.js', import.meta.url).href;
  expect(fs.readFileSync(new URL(target), 'utf8')).toContain('verificationHostContext');
  const child = spawnSync(process.execPath, ['--import', loader, '--input-type=module', '-e', `await import(${JSON.stringify(target)})`], { encoding: 'utf8', cwd: home, env: {}, timeout: 10000 });
  expect(child.status, child.stderr).toBe(0);
}, 150000);
it('E8 the recovery writer inherits both host acceptance and key preflight', async () => {
  const { EffectLedger } = await import('../../../../src/effects/ledger.js');
  const { bindHostAcceptance, requiresHostAcceptance } = await import('../../../../src/effects/host-registry/host-acceptance.js');
  const { recoveryWriter } = await import('../../../../src/effects/lock-recovery.js');
  const preflight = vi.fn(async () => { throw new Error('HOST_REGISTRY_CHANGED'); });
  const ledger = bindHostAcceptance(new EffectLedger({ projectDir: workspace, scope: { tenant: 'local', project: 'fixture', subsystem: 'custom' }, writer: 'cli', keyProvider: { name: 'fixture', load: async () => { throw new Error('unused'); }, preflight } }), true);
  const writer = recoveryWriter(ledger, 'writer-cli'); expect(requiresHostAcceptance(writer)).toBe(true);
  await expect(writer.signingPreflight()).rejects.toThrow('HOST_REGISTRY_CHANGED'); expect(preflight).toHaveBeenCalledOnce();
});
it.skipIf(process.platform !== 'linux')('B7 real foreground PTY consent closes its own descriptors once', async () => {
  const { spawnSync } = await import('node:child_process');
  const target = new URL('../../../../src/effects/host-registry/terminal.ts', import.meta.url).href;
  const code = `const {terminalConfirm}=await import(${JSON.stringify(target)}); await terminalConfirm('synthetic terminal regression','approved');`;
  const quote = (value: string) => `'${value.replaceAll("'", "'\"'\"'")}'`;
  const command = [process.execPath, '--import', 'tsx', '--input-type=module', '-e', code].map(quote).join(' ');
  const child = spawnSync('/usr/bin/script', ['-q', '-e', '-c', command, '/dev/null'], { input: 'approved\n', encoding: 'utf8', cwd: process.cwd(), env: { PATH: '/usr/bin:/bin', HOME: home }, timeout: 10000 });
  expect(child.status, child.stdout + child.stderr).toBe(0); expect(child.stdout).toContain('Type approved:'); expect(child.stdout + child.stderr).not.toContain('EBADF');
}, 15000);
it.each(['linux', 'darwin'] as const)('N5 %s live-file checks compare identities across case aliases', system => {
  runtime.platform = () => system;
  if (system === 'darwin') runtime.exec = (file: string) => file === '/bin/ps' ? 'Tue Dec 15 18:00:00 2026' : 'drwx------ 1 fixture fixture 0 Dec 15 00:00 fixture\n';
  const paths = system === 'darwin' ? accountPaths() : initializeSecurityDirectory({});
  if (system === 'darwin') {
    expect(() => initializeSecurityDirectory({})).toThrow('Signing on macOS is not qualified yet');
    fs.mkdirSync(paths.security, { recursive: true, mode: 0o700 }); // Synthetic read-only authority fixture; no signing initialization.
  }
  const registry: any = emptyRegistry(); registry.revision = 1;
  const root = signedRoot(authorizationRoot()), boot = bootstrapTrustRoot(root, sha256(root));
  const rootFile = join(workspace, '.aiwg/security/artifact-trust-root.json'), stateFile = join(workspace, '.aiwg/security/artifact-trust-state.json');
  fs.writeFileSync(rootFile, root); fs.writeFileSync(stateFile, canonicalJson(boot.state));
  registry.projects.push({ id: 'fixture', workspace: directoryIdentity(workspace), gitDir: null, artifactRoot: directoryIdentity(join(workspace, '.aiwg')), tenant: 'local', project: 'fixture', routine: {}, approvals: [], retiredApprovals: [], acceptedRoot: { version: 2, rootSha256: 'a'.repeat(64) }, acceptedStateDigest: null, approvalPolicy: 'legacy-bound', adminPolicy: 'terminal-or-grant', ceilingPreimages: [], formatFloors: [], archivedTrust: [], dormantSubsystems: ['review', 'job', 'delivery', 'custom'] });
  fs.writeFileSync(paths.registry, canonicalJson(registry), { mode: 0o600 });
  const mapped = (path: any) => typeof path === 'string' ? path.replace('/.AIWG/SECURITY', '/.aiwg/security') : path;
  const previous = runtime.fs;
  runtime.fs = { ...previous, statSync: (path: any, ...args: any[]) => previous.statSync(mapped(path), ...args), realpathSync: (path: any) => previous.realpathSync(mapped(path)).replace('/.aiwg/security', '/.AIWG/SECURITY') };
  expect(() => verificationHostContext(home, rootFile.replace('/.aiwg/security', '/.AIWG/SECURITY'), stateFile.replace('/.aiwg/security', '/.AIWG/SECURITY'), root, boot.state)).toThrow('HOST_ROOT_MISMATCH');
  // publicStateTarget resolves the parent through node:fs; alias its enrolled control directory instead.
  runtime.fs = { ...previous, statSync: (path: any, ...args: any[]) => previous.statSync(mapped(path), ...args) };
  registry.projects[0].workspace.path = workspace.replace('/workspace', '/WORKSPACE');
  const controlAlias = (path: any) => mapped(typeof path === 'string' ? path.replace('/WORKSPACE', '/workspace') : path);
  runtime.fs.statSync = (path: any, ...args: any[]) => previous.statSync(controlAlias(path), ...args);
  fs.writeFileSync(paths.registry, canonicalJson(registry), { mode: 0o600 });
  expect(() => publicStateTarget(join(workspace, '.aiwg/security/absent.json'))).toThrow('outside live trust');
});
