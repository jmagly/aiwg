// Qualification Git children use a fixed environment without changing ordinary file-key sessions.
import { AsyncLocalStorage } from 'node:async_hooks';
const scope = new AsyncLocalStorage<string>();
export const withQualificationEnvironment = <T>(home: string, run: () => Promise<T>): Promise<T> => scope.run(home, run);
export function qualificationGitEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const home = scope.getStore();
  return home === undefined ? env : { PATH: '/usr/bin:/bin', LC_ALL: 'C', HOME: home,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
}
