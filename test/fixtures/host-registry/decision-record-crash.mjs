// Kill only this disposable recorder at the descriptor-relative audit rename.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { runtime } from '../../../dist/src/effects/host-registry/runtime.mjs';
import { createEffectHandler } from '../../../dist/src/cli/handlers/effect.js';
import { installHostRegistryUnitAccount } from '../../helpers/host-registry-account.mjs';

const [home, ...args] = process.argv.slice(2);
installHostRegistryUnitAccount(home, runtime, { allowTmpfs: true });
runtime.approvalAnchor = { path: join(home, 'human-approvers.json'), uid: process.getuid() };
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
  if (String(from).includes('/.decision-') && String(to).endsWith('/audit.jsonl')) process.kill(process.pid, 'SIGKILL');
  return rename(from, to);
};
syncBuiltinESMExports();
const result = await createEffectHandler().execute({ args, rawArgs: ['effect', ...args], cwd: process.cwd() });
throw new Error('Recorder missed the crash boundary: ' + result.message);
