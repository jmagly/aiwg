// Both entry points require the same real-account checks; host names and unrelated projects are unrestricted.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const state = vi.hoisted(() => ({ home: '', uid: 1234, host: 'any-linux', pathHome: '', pathUid: 1234, projects: [] as any[] }));
vi.mock('node:os', async original => ({ ...await original<typeof import('node:os')>(), hostname: () => state.host,
  userInfo: () => ({ username: 'ordinary-user', uid: state.uid, homedir: state.home }) }));
vi.mock('../../../src/effects/host-registry/files.mjs', () => ({
  accountPaths: () => ({ account: { homedir: state.pathHome, uid: state.pathUid }, security: join(state.pathHome, '.config/aiwg/security') }), checkedAncestors() {},
}));
vi.mock('../../../tools/security/piv/qualification-evidence.mjs', () => ({ protectedDirectory: vi.fn() }));
vi.mock('../../../tools/security/piv/qualification-api.mjs', async original => ({ ...await original<Record<string, unknown>>(),
  impl: async (name: string) => name.endsWith('hardware-account.js') ? import('../../../src/effects/host-registry/hardware-account.js')
    : name.endsWith('project-artifacts-runtime.mjs') ? { resolveProjectAiwgDir: (workspace: string) => workspace + '/.aiwg' }
    : name.endsWith('retired-workspace.js') ? { assertWorkspaceNotRetired() {} }
    : name.endsWith('files.mjs') ? { accountPaths: () => ({ account: { uid: 1234 } }) }
    : name.endsWith('identity.mjs') ? { directoryIdentity: (path: string) => ({ inode: String(statSync(path).ino) }),
      sameFilesystemIdentity: (a: any, b: any) => a.inode === b.inode }
    : { readJevRegistry: async () => ({ registry: { projects: state.projects } }) },
}));
import { qualificationAccount } from '../../../tools/security/piv/qualification-account.mjs';
import { protectedDirectory } from '../../../tools/security/piv/qualification-evidence.mjs';
import { withHardwareCandidate } from '../../../src/effects/host-registry/hardware-bootstrap.js';
let options: any;
const provider = { id: 'piv', kind: 'hardware', qualification: null } as any;
const registry = () => ({ tools: [], credentialInputs: [], tombstones: [], jevRefusals: [], providers: [provider], projects: state.projects }) as any;
beforeEach(() => {
  state.home = mkdtempSync(join(tmpdir(), 'piv-account-')); state.pathHome = state.home;
  state.uid = state.pathUid = 1234; state.projects = []; state.host = 'any-linux';
  for (const k of Object.keys(process.env)) if (/PIN|PUK|MANAGEMENT.?KEY|TOKEN|SECRET|LD_|PYTHON|NODE_OPTIONS|AIWG_CONFIG|XDG_|^GIT_|^AIWG_(ARTIFACTS_PATH|PROJECT_ARTIFACTS_PATH|PROJECT_AIWG_DIR)$/i.test(k)) vi.stubEnv(k, undefined);
  vi.stubEnv('HOME', state.home); vi.spyOn(process, 'getuid').mockReturnValue(1234); vi.spyOn(process, 'geteuid').mockReturnValue(1234);
  options = { workspace: join(state.home, 'workspace'), 'evidence-dir': join(state.home, 'evidence') };
  mkdirSync(options.workspace); mkdirSync(options['evidence-dir']); vi.clearAllMocks();
});
afterEach(() => { rmSync(state.home, { recursive: true, force: true }); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
it.each(['titan', 'titan.example', 'noodle', 'personal-laptop'])('accepts Linux host %s and leaves projects elsewhere untouched', async host => {
  state.host = host; state.projects = [{ workspace: { path: '/elsewhere/project' }, artifactRoot: { path: '/elsewhere/artifacts' }, routine: {}, approvals: [], retiredApprovals: [] }];
  const before = JSON.stringify(state.projects);
  await expect(withHardwareCandidate(registry(), provider, async () => 'candidate')).resolves.toBe('candidate');
  await expect(qualificationAccount(options)).resolves.toMatchObject({ uid: 1234 });
  expect(protectedDirectory).toHaveBeenCalledWith(options.workspace, 1234);
  expect(protectedDirectory).toHaveBeenCalledWith(options['evidence-dir'], 1234);
  expect(JSON.stringify(state.projects)).toBe(before);
});
it.each(['root', 'uid-euid', 'home', 'paths-home', 'paths-uid', 'non-linux'])('both entry points refuse %s', async mode => {
  if (mode === 'root') { state.uid = 0; vi.mocked(process.getuid).mockReturnValue(0); vi.mocked(process.geteuid).mockReturnValue(0); }
  if (mode === 'uid-euid') vi.mocked(process.geteuid).mockReturnValue(2000);
  if (mode === 'home') vi.stubEnv('HOME', '/other');
  if (mode === 'paths-home') state.pathHome = '/other';
  if (mode === 'paths-uid') state.pathUid = 2000;
  if (mode === 'non-linux') vi.stubGlobal('process', new Proxy(process, { get: (target, key) => key === 'platform' ? 'darwin' : Reflect.get(target, key) }));
  await expect(withHardwareCandidate(registry(), provider, async () => {})).rejects.toThrow('HARDWARE_BOOTSTRAP_ACCOUNT_REQUIRED');
  await expect(qualificationAccount(options)).rejects.toThrow('PIV_QUALIFICATION_ACCOUNT_REQUIRED');
});
it.each(['PIV_PIN', 'PUK', 'MANAGEMENT_KEY', 'ACCESS_TOKEN', 'SECRET', 'LD_PRELOAD', 'PYTHONPATH', 'NODE_OPTIONS', 'AIWG_CONFIG', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'AIWG_ARTIFACTS_PATH', 'AIWG_PROJECT_ARTIFACTS_PATH', 'AIWG_PROJECT_AIWG_DIR', 'GIT_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_CONFIG_COUNT', 'GIT_FUTURE_OVERRIDE'])(
  'both entry points refuse dirty environment %s', async name => {
    vi.stubEnv(name, 'canary');
    await expect(withHardwareCandidate(registry(), provider, async () => {})).rejects.toThrow('HARDWARE_BOOTSTRAP_ACCOUNT_REQUIRED');
    await expect(qualificationAccount(options)).rejects.toThrow('PIV_QUALIFICATION_ACCOUNT_REQUIRED');
  });
it.each(['workspace', 'evidence-dir'])('refuses %s outside the account home', async name => {
  options[name] = state.home + '-sibling';
  await expect(qualificationAccount(options)).rejects.toThrow('PIV_QUALIFICATION_ACCOUNT_REQUIRED');
});
it.each(['ledger', 'config', 'pointer', 'git', 'enrollment', 'inode-enrollment'])('refuses nonfresh workspace: %s', async mode => {
  if (mode === 'enrollment') state.projects = [{ workspace: { path: options.workspace } }];
  else if (mode === 'inode-enrollment') { const st = statSync(options.workspace); state.projects = [{ workspace: { path: '/old', inode: String(st.ino) } }]; }
  else if (mode === 'ledger') { mkdirSync(join(options.workspace, '.aiwg/effects'), { recursive: true }); }
  else writeFileSync(join(options.workspace, mode === 'config' ? 'aiwg.config' : mode === 'pointer' ? '.aiwg-location' : '.git'), 'prior');
  await expect(qualificationAccount(options)).rejects.toThrow('PIV_WORKSPACE_RECOVERY_REQUIRED');
});
it.each(['routine', 'approvals'])('refuses a candidate referenced by another project: %s', async kind => {
  state.projects = [{ id: 'other', retiredApprovals: [], routine: kind === 'routine' ? { custom: { providerRef: provider.id } } : {}, approvals: kind === 'approvals' ? [{ providerRef: provider.id }] : [] }];
  await expect(withHardwareCandidate(registry(), provider, async () => {})).rejects.toThrow('HARDWARE_BOOTSTRAP_CANDIDATE_REQUIRED');
});
