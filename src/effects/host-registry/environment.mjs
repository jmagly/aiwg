// Signing preflight order and empty helper environments; Jev absence never calls this module.
import { directoryIdentity } from './identity.mjs';
import { signingPlatformRefusal } from './platform-qualification.mjs';
import { runtime } from './runtime.mjs';
import { refuse } from './errors.mjs';
import { assertAccount, checkedAncestors, assertDarwinAcl } from './files.mjs';
import { join } from 'node:path';
const present = (env, key) => Object.hasOwn(env, key);
export function assertSigningBoundary(env = process.env) {
  if (present(env, 'AIWG_ROLE_BOUNDARY')) refuse('ROLE_BOUNDARY_REFUSED');
  try { runtime.fs.lstatSync('/run/aiwg-role/boundary'); refuse('ROLE_BOUNDARY_REFUSED'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
}
export function assertSigningPlatform() {
  const platform = runtime.platform();
  const refusal = signingPlatformRefusal(platform);
  if (refusal) refuse(refusal.code, refusal.message);
  if (!['linux', 'darwin'].includes(platform)) refuse('SIGNING_PLATFORM_UNSUPPORTED');
}
export function assertSigningEnvironment(env = process.env, network = false, execArgv = runtime.execArgv(), context) {
  const paths = assertAccount(context);
  for (const key of Object.keys(env)) {
    if (key === 'AIWG_EFFECT_LEDGER_TEST_KEY' || key === 'NODE_USE_ENV_PROXY' || key === 'NODE_PATH' || key === 'SSLKEYLOGFILE'
      || key.startsWith('LD_') || key.startsWith('DYLD_')) refuse('UNSAFE_SIGNING_ENVIRONMENT', key);
  }
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') refuse('UNSAFE_SIGNING_ENVIRONMENT', 'NODE_TLS_REJECT_UNAUTHORIZED');
  if (env.AIWG_CONFIG !== undefined && env.AIWG_CONFIG !== join(paths.account.homedir, '.config/aiwg')) refuse('UNSAFE_SIGNING_ENVIRONMENT', 'AIWG_CONFIG');
  if (env.NODE_DEBUG?.split(/[\s,]+/).some(x => /[*?]/.test(x) || /^(http|https|http2|net|tls|child_process)$/i.test(x))) refuse('UNSAFE_SIGNING_ENVIRONMENT', 'NODE_DEBUG');
  const options = [...execArgv, ...(env.NODE_OPTIONS?.match(/(?:"[^"]*"|'[^']*'|\S+)/g) ?? [])];
  // Unknown NODE_OPTIONS are refused rather than interpreting a novel injection syntax.
  if (env.NODE_OPTIONS?.trim()) refuse('UNSAFE_SIGNING_ENVIRONMENT', 'NODE_OPTIONS');
  for (const arg of options) if (/^(?:-[ri].*|--(?:require|import|(?:experimental-)?loader|inspect[^=]*|debug[^=]*|tls-keylog|use-env-proxy|use-system-ca|use-openssl-ca|openssl-config))(?:=|$)/.test(arg)) refuse('UNSAFE_SIGNING_OPTION', arg.startsWith('--') ? arg.split('=')[0] : arg.slice(0, 2));
  if (network) for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR']) {
    if (present(env, key)) refuse('UNSAFE_SIGNING_ENVIRONMENT', key);
  }
}
export function linuxNativeEnvironment(env = process.env, context) {
  const paths = assertAccount(context);
  if (runtime.platform() !== 'linux') refuse('LINUX_NATIVE_PROFILE_REQUIRED');
  const dir = paths.context.platformPaths.runtimeDirectory;
  const bus = `${dir}/bus`;
  const expected = { XDG_RUNTIME_DIR: dir, DBUS_SESSION_BUS_ADDRESS: `unix:path=${bus}` };
  for (const [key, value] of Object.entries(expected)) if (present(env, key) && env[key] !== value) refuse('LINUX_BUS_REDIRECTED', key);
  const recheck = checkedAncestors(dir, paths.account.uid, dir);
  const st = runtime.fs.lstatSync(bus);
  if (st.isSymbolicLink() || !st.isSocket() || st.uid !== paths.account.uid) refuse('LINUX_BUS_UNSAFE');
  recheck();
  return { HOME: paths.account.homedir, LC_ALL: 'C', ...expected };
}
export function macOsKeychainRead(provider, operation = 'read', context) {
  const paths = assertAccount(context);
  if (runtime.platform() !== 'darwin') refuse('MACOS_PROFILE_REQUIRED');
  if (operation !== 'read') refuse('MACOS_KEYCHAIN_WRITE_UNSUPPORTED');
  const keychain = paths.context.platformPaths.keychain;
  if (provider.keychainPath !== keychain) refuse('MACOS_KEYCHAIN_PATH_MISMATCH');
  checkedAncestors(join(paths.account.homedir, 'Library/Keychains'), paths.account.uid);
  const st = runtime.fs.lstatSync(keychain);
  if (st.isSymbolicLink() || !st.isFile() || st.uid !== paths.account.uid || st.nlink !== 1 || (st.mode & 0o077)) refuse('MACOS_KEYCHAIN_UNSAFE');
  assertDarwinAcl(join(paths.account.homedir, 'Library/Keychains'));
  assertDarwinAcl(keychain);
  // Session proof and pinned executable identity come from the existing native provider owner.
  // No helper is spawned until that owner supplies the qualified session check.
  return { executable: '/usr/bin/security', args: ['find-generic-password', '-a', provider.account, '-s', provider.service, '-w', keychain],
    cwd: '/', env: { HOME: paths.account.homedir, LC_ALL: 'C' } };
}
export function qualifyAccountStorage(context) {
  const paths = assertAccount(context);
  for (const path of [paths.account.homedir, join(paths.account.homedir, '.config'), join(paths.account.homedir, '.config/aiwg'), paths.security]) {
    try { runtime.fs.lstatSync(path); } catch (error) { if (error.code === 'ENOENT') break; throw error; }
    directoryIdentity(path, paths.context);
  }
}
export function signingPreflight(env = process.env, network = false, execArgv = runtime.execArgv(), context) {
  assertSigningBoundary(env);
  assertSigningPlatform();
  qualifyAccountStorage(context);
  assertSigningEnvironment(env, network, execArgv, context);
}

// Public adoption previews retain account/environment/storage checks without enabling any signer.
export function adoptionPlanningPreflight(env = process.env, execArgv = runtime.execArgv()) {
  assertSigningBoundary(env);
  if (runtime.platform() !== 'darwin') assertSigningPlatform();
  qualifyAccountStorage();
  assertSigningEnvironment(env, false, execArgv);
}
