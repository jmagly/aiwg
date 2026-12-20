// Acquire one protected record snapshot for both routing and preparation.
import { dirname } from 'node:path';
import { absolute, type RegistryArgs } from './arguments.js';
import { accountPaths, checkedAncestors, checkedFile } from './files.mjs';

export function readRegistrationRecord(args: RegistryArgs): Buffer {
  const path = absolute(args, 'record-file'), uid = accountPaths().account.uid;
  const recheck = checkedAncestors(dirname(path), uid);
  const bytes = checkedFile(path, uid, 65536); recheck();
  return bytes;
}
