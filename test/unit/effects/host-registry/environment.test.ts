import { rejectedSigningEnvironmentName } from '../../../helpers/account-signing.js';
import { beforeEach, afterEach, describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { assertDarwinAcl } from '../../../../src/effects/host-registry/files.mjs';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { signingPreflight, assertSigningEnvironment, linuxNativeEnvironment, macOsKeychainRead } from '../../../../src/effects/host-registry/environment.mjs';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
let home: string, restore: () => void, platform: typeof runtime.platform, originalExec: typeof runtime.exec;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'registry-env-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true }); platform = runtime.platform; originalExec = runtime.exec; });
afterEach(() => { restore(); runtime.platform = platform; runtime.exec = originalExec; rmSync(home, { recursive: true, force: true }); });
describe('signing environment order', () => {
  it.each(['', '1'])('refuses present boundary %j before OS checks', value => {
    runtime.platform = () => 'win32';
    expect(() => signingPreflight({ AIWG_ROLE_BOUNDARY: value }, false, [])).toThrow('ROLE_BOUNDARY_REFUSED');
  });
  it('refuses dangling fixed boundary marker before account/provider checks', () => {
    runtime.fs = { ...runtime.fs, lstatSync(path: string, ...args: any[]) { if (path === '/run/aiwg-role/boundary') return {}; return runtime.fs.statSync(path, ...args); } };
    expect(() => signingPreflight({}, false, [])).toThrow('ROLE_BOUNDARY_REFUSED');
  });
  it.each([rejectedSigningEnvironmentName, 'NODE_USE_ENV_PROXY', 'NODE_PATH', 'SSLKEYLOGFILE', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES'])('refuses %s including empty value', key => {
    expect(() => assertSigningEnvironment({ [key]: '' }, false, [])).toThrow(key);
  });
  it.each(['--require=x', '--require x', '--import=x', '--loader=x', '--inspect=0', '--tls-keylog=x', '--use-env-proxy', '--use-system-ca'])('refuses NODE_OPTIONS %s with name-only diagnosis', arg => {
    expect(() => assertSigningEnvironment({ NODE_OPTIONS: arg }, false, [])).toThrow('NODE_OPTIONS');
  });
  it.each(['--require=x', '--require', '--import=x', '--loader=x', '--experimental-loader=x', '--inspect-brk=0', '--tls-keylog=x', '--use-system-ca'])('refuses execArgv %s', arg => {
    expect(() => assertSigningEnvironment({}, false, [arg, '/private/not-reported'])).toThrow('UNSAFE_SIGNING_OPTION');
  });
  it.each(['http', 'https', 'http2', 'tls', 'net', 'child_process', '*', 'H*'])('refuses NODE_DEBUG %s', debug => {
    expect(() => assertSigningEnvironment({ NODE_DEBUG: debug }, false, [])).toThrow('NODE_DEBUG');
  });
  it('refuses disabled TLS and noncanonical config', () => {
    expect(() => assertSigningEnvironment({ NODE_TLS_REJECT_UNAUTHORIZED: '0' }, false, [])).toThrow('NODE_TLS_REJECT_UNAUTHORIZED');
    expect(() => assertSigningEnvironment({ AIWG_CONFIG: '/project/config' }, false, [])).toThrow('AIWG_CONFIG');
  });
  it.each(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR'])('ignores %s locally but refuses it for network sources', key => {
    expect(() => assertSigningEnvironment({ [key]: 'sensitive-hidden' }, false, [])).not.toThrow();
    expect(() => assertSigningEnvironment({ [key]: 'sensitive-hidden' }, true, [])).toThrow(key);
  });
  it('refuses Windows signing only before account access', () => {
    runtime.platform = () => 'win32';
    expect(() => signingPreflight({}, false, [])).toThrow('Signing on Windows is not supported yet.');
  });
  it.each(['write', 'provision', 'rotate', 'remove'])('macOS %s refuses before helper spawn', operation => {
    runtime.platform = () => 'darwin';
    runtime.exec = () => { throw new Error('helper must never spawn'); };
    expect(() => macOsKeychainRead({} as any, operation)).toThrow('MACOS_KEYCHAIN_WRITE_UNSUPPORTED');
  });
});
describe('Linux native bus', () => {
  it('accepts 0666 socket behind owned 0700 runtime directory and fills absent variables', async () => {
    runtime.platform = () => 'linux';
    const directory = join(home, 'runtime'); mkdirSync(directory, { mode: 0o700 });
    const socket = join(directory, 'bus');
    const server = createServer(); await new Promise<void>(resolve => server.listen(socket, resolve));
    try {
      chmodSync(socket, 0o666);
      const uid = process.getuid!(), previous = runtime.fs;
      runtime.fs = { ...previous, lstatSync(path: string, ...args: any[]) {
        if (path === `/run/user/${uid}`) return previous.lstatSync(directory, ...args);
        if (path === `/run/user/${uid}/bus`) return previous.lstatSync(socket, ...args);
        if (path === '/run' || path === '/run/user') return previous.lstatSync(home, ...args);
        return previous.lstatSync(path, ...args);
      } };
      expect(linuxNativeEnvironment({})).toMatchObject({ XDG_RUNTIME_DIR: `/run/user/${uid}`, DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${uid}/bus` });
      chmodSync(directory, 0o755);
      expect(() => linuxNativeEnvironment({})).toThrow('REGISTRY_DIRECTORY_MODE');
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it.each([{ XDG_RUNTIME_DIR: '' }, { XDG_RUNTIME_DIR: '/tmp/other' }, { DBUS_SESSION_BUS_ADDRESS: '' }, { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/tmp/bus' }, { DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${process.getuid!()}/bus,guid=123` }])('refuses redirected bus %j before connection', env => {
    runtime.platform = () => 'linux';
    expect(() => linuxNativeEnvironment(env)).toThrow('LINUX_BUS_REDIRECTED');
  });
});

describe('Darwin ACL fail-closed policy (parser unit fixtures, not macOS qualification)', () => {
  it.each(['-rw-------+ 1 fixture staff 0 Dec 15 file', '-rw-------@ 1 fixture staff 0 Dec 15 file\n 0: user:fixture deny write', '-rw------- 1 fixture staff 0 Dec 15 file\n 0: user:other inherited allow write'])('refuses extended ACL %s', output => {
    runtime.platform = () => 'darwin'; runtime.exec = () => output;
    expect(() => assertDarwinAcl(home)).toThrow('MACOS_EXTENDED_ACL_UNSUPPORTED');
  });
  it.each(['', 'truncated output'])('refuses inconclusive ACL %j', output => {
    runtime.platform = () => 'darwin'; runtime.exec = () => output;
    expect(() => assertDarwinAcl(home)).toThrow('MACOS_ACL_UNAVAILABLE');
  });
});
