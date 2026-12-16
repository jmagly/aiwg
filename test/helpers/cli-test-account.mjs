// Serialize synthetic account authority for the unshipped subprocess launcher.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
export const accountCli = fileURLToPath(new URL('./aiwg-cli-test-account.mjs', import.meta.url));
export function writeCliTestAccount(directory, seed) {
  const home = join(directory, 'test-account');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const file = join(directory, 'test-account.json');
  writeFileSync(file, JSON.stringify({ home, uid: process.getuid(), seed,
    platformPaths: { runtimeDirectory: join(home, 'run'), keychain: join(home, 'login.keychain-db') } }), { mode: 0o600 });
  return file;
}
export function accountCliArgs(file, args = [], entry) {
  return [accountCli, file, ...(entry ? ['--entry', entry] : []), ...args];
}
