// Explicit enrollment preparation only; readers and status never create or repair account state.
import { join } from 'node:path';
import { runtime } from './runtime.mjs';
import { assertAccount, checkedAncestors, fsyncDirectory } from './files.mjs';
import { signingPreflight } from './environment.mjs';
export function initializeSecurityDirectory(env = process.env, context) {
  signingPreflight(env, false, undefined, context);
  const paths = assertAccount(context);
  let current = paths.account.homedir;
  checkedAncestors(current, paths.account.uid);
  for (const segment of ['.config', 'aiwg', 'security']) {
    const parent = current; current = join(current, segment);
    try {
      runtime.fs.mkdirSync(current, { mode: 0o700 });
      // A parent setgid/default ACL must not accidentally publish an unsafe new private directory.
      runtime.fs.chmodSync(current, 0o700);
      fsyncDirectory(parent);
    } catch (error) { if (error.code !== 'EEXIST') throw error; }
    checkedAncestors(current, paths.account.uid, current === paths.security ? current : undefined);
  }
  signingPreflight(env, false, undefined, context);
  return paths;
}
