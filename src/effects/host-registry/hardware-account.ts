// Qualification uses the real Linux account identity and a credential-free process environment.
import { userInfo } from 'node:os';
import { accountPaths } from './files.mjs';
export function qualificationAccount() {
  const account = userInfo(), paths = accountPaths();
  if (process.platform !== 'linux' || account.uid === 0 || process.getuid?.() !== account.uid
    || process.geteuid?.() !== account.uid || process.env.HOME !== account.homedir
    || paths.account.homedir !== account.homedir || paths.account.uid !== account.uid
    || Object.keys(process.env).some(k => /PIN|PUK|MANAGEMENT.?KEY|TOKEN|SECRET|LD_|PYTHON|NODE_OPTIONS|AIWG_CONFIG|XDG_|^GIT_|^AIWG_(ARTIFACTS_PATH|PROJECT_ARTIFACTS_PATH|PROJECT_AIWG_DIR)$/i.test(k))) {
    throw new Error('HARDWARE_BOOTSTRAP_ACCOUNT_REQUIRED');
  }
  return { account, paths };
}
