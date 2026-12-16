// In-process account authority; production resolution reads only the OS account database.
import { join, isAbsolute } from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { runtime } from './runtime.mjs';
import { refuse } from './errors.mjs';
const scope = new AsyncLocalStorage();
export function accountContext(context = scope.getStore() ?? runtime.accountContext) {
  if (context !== undefined) {
    if (!context || typeof context.home !== 'string' || !isAbsolute(context.home)
      || !Number.isSafeInteger(context.uid) || context.uid < 0
      || !context.platformPaths || !['runtimeDirectory', 'keychain'].every(key =>
        typeof context.platformPaths[key] === 'string' && isAbsolute(context.platformPaths[key]))
      || (context.allowTmpfs !== undefined && typeof context.allowTmpfs !== 'boolean')) refuse('ACCOUNT_IDENTITY_UNAVAILABLE');
    return context;
  }
  const account = runtime.account();
  return Object.freeze({ home: account.homedir, uid: account.uid,
    platformPaths: Object.freeze({ runtimeDirectory: `/run/user/${account.uid}`,
      keychain: join(account.homedir, 'Library/Keychains/login.keychain-db') }), allowTmpfs: false });
}
export function withAccountContext(context, callback) {
  const checked = accountContext(context);
  return scope.run(Object.freeze({ ...checked, platformPaths: Object.freeze({ ...checked.platformPaths }) }), callback);
}
