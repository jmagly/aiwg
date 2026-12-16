import { canonicalJson } from '../../security/artifact-trust.js';
import { parsePublicJson } from '../../security/trust-public-io.js';
// The host retains its preparation-time sample; an editable public appendix supplies no clock authority.
import { join } from 'node:path';
import { runtime } from './runtime.mjs';
import { initializeSecurityDirectory } from './initialize.mjs';
import { accountPaths, atomicPublish, checkedFile, digest, checkedAncestors, fsyncDirectory } from './files.mjs';
export function retainRenewalPreparation(bytes: Buffer): void {
  const paths = initializeSecurityDirectory({});
  const directory = join(paths.security, 'preparations');
  try { runtime.fs.mkdirSync(directory, { mode: 0o700 }); fsyncDirectory(paths.security); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  checkedAncestors(directory, paths.account.uid, directory);
  atomicPublish(join(directory, `${digest(bytes).slice(7)}.json`), bytes, paths.account.uid);
}
export function assertRenewalPreparation(bytes: Buffer): void {
  bytes = Buffer.from(canonicalJson(parsePublicJson(bytes)) + '\n');
  const paths = accountPaths(), directory = join(paths.security, 'preparations');
  checkedAncestors(directory, paths.account.uid, directory);
  const retained = checkedFile(join(directory, `${digest(bytes).slice(7)}.json`), paths.account.uid);
  if (!retained.equals(bytes)) throw new Error('RENEWAL_PREPARATION_CHANGED');
}
