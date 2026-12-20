// Supply an explicit temporary account context and synthetic metadata only in unit tests.
import * as fs from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, resolve } from 'node:path';
import { runtime } from '../../src/effects/host-registry/runtime.mjs';
export function installHostRegistryUnitAccount(home, target = runtime, { allowTmpfs = false } = {}) {
  const realSecurity = resolve(userInfo().homedir, '.config/aiwg/security');
  if (resolve(home, '.config/aiwg/security') === realSecurity) throw new Error('REAL_ACCOUNT_REGISTRY_FORBIDDEN');
  fs.chmodSync(home, 0o700);
  const previous = { account: target.account, fs: target.fs, execArgv: target.execArgv, volume: target.volume, accountContext: target.accountContext };
  target.accountContext = { home, uid: process.getuid(), allowTmpfs,
    platformPaths: { runtimeDirectory: `/run/user/${process.getuid()}`, keychain: resolve(home, 'Library/Keychains/login.keychain-db') } };
  const traversal = new Set();
  for (let path = dirname(resolve(home)); path !== dirname(path); path = dirname(path)) traversal.add(path);
  target.execArgv = () => [];
  target.volume = path => {
    if (!allowTmpfs && fs.statfsSync(path).type === 0x01021994) throw Object.assign(new Error('FS_TMPFS_UNSUPPORTED'), { code: 'FS_TMPFS_UNSUPPORTED' });
    return { filesystemUuid: '12345678-1234-4234-8234-123456789abc', filesystemProfile: 'linux-ext4-v1' };
  };
  target.fs = { ...fs, lstatSync(path, ...options) {
    const stat = fs.lstatSync(path, ...options);
    if (!traversal.has(String(path))) return stat;
    // Synthetic traversal metadata is permitted only by the design's in-process OS/FS seam.
    return new Proxy(stat, { get(value, key) {
      if (key === 'uid') return value.uid === (options[0]?.bigint ? BigInt(process.getuid()) : process.getuid()) ? value.uid : options[0]?.bigint ? 0n : 0;
      if (key === 'mode') return typeof value.mode === 'bigint' ? value.mode & ~0o022n : value.mode & ~0o022;
      const field = Reflect.get(value, key); return typeof field === 'function' ? field.bind(value) : field;
    } });
  } };
  // Dynamic guard complements source inventory: indirect access is refused before OS I/O.
  for (const name of ['lstatSync', 'statSync', 'openSync', 'readFileSync', 'writeFileSync', 'mkdirSync', 'renameSync', 'unlinkSync', 'linkSync']) {
    const method = target.fs[name];
    target.fs[name] = (...args) => {
      for (const input of args.slice(0, name === 'renameSync' || name === 'linkSync' ? 2 : 1)) if (typeof input === 'string') {
        const path = resolve(input);
        if (path === realSecurity || path.startsWith(realSecurity + '/')) throw new Error('REAL_ACCOUNT_REGISTRY_FORBIDDEN');
      }
      return method(...args);
    };
  }
  return () => Object.assign(target, previous);
}
// Negative-only fixture: injected key material is always refused, never used as a test signer.
export function refusedLedgerKeyEnvironment(value, markers = {}) {
  return { ...markers, AIWG_EFFECT_LEDGER_TEST_KEY: value };
}
