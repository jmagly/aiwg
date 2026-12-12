// Only the file auth backend is shared. Never copy credentials or expose them
// in command output. No hooks, plugins, profiles or config enter this home.
import { mkdtemp, symlink, lstat, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export async function prepareCodexRoleHome(environment, base = tmpdir()) {
  const source = environment.CODEX_HOME ?? (environment.HOME && join(environment.HOME, '.codex'));
  if (!source || !source.startsWith('/')) throw new Error('Codex role isolation requires an absolute auth home');
  const home = await mkdtemp(join(base, 'aiwg-codex-role-home-'));
  let auth;
  try {
    auth = await realpath(join(source, 'auth.json'));
    if (!(await lstat(auth)).isFile()) throw new Error('Codex auth input must be a regular file');
    await symlink(auth, join(home, 'auth.json'));
    return { home, auth, cleanup: () => rm(home, { recursive: true, force: true }) };
  } catch (error) {
    if (error.code === 'ENOENT') return { home, cleanup: () => rm(home, { recursive: true, force: true }) };
    await rm(home, { recursive: true, force: true }); throw error;
  }
}
