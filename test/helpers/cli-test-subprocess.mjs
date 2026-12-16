// Keep the synchronous hook adapter's nested helper in the same synthetic account.
export * from '../../dist/src/process/bounded-child-process.mjs?account-original';
import { boundedSpawnSync as original } from '../../dist/src/process/bounded-child-process.mjs?account-original';
import { accountCliArgs } from './cli-test-account.mjs';
let accountFile;
export function initializeTestSubprocess(file) { accountFile = file; }
export function boundedSpawnSync(command, args, tier, options) {
  if (command === process.execPath && args[0]?.endsWith('/tools/cli/hook-admin-plan.mjs')) {
    if (!accountFile) throw new Error('Synthetic subprocess account required');
    args = accountCliArgs(accountFile, args.slice(1), args[0]);
  }
  return original(command, args, tier, options);
}
