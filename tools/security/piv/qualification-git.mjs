// Import a template-free Git skeleton into the workspace through exclusive manifest creations.
import { mkdtempSync, readdirSync, readFileSync, lstatSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { requireCase } from './qualification-api.mjs';
import { MAX_CREATION_BYTES } from './qualification-creation.mjs';
export function createWorkspaceGit(ctx, manifest, reuse) {
  const scratch = mkdtempSync(join(tmpdir(), 'aiwg-piv-git-'));
  try {
    const git = spawnSync('/usr/bin/git', ['-c', 'init.templateDir=', '-C', scratch, 'init', '--quiet'],
      { cwd: '/', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C', HOME: ctx.account.homedir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
        encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 8192 });
    requireCase(!git.error && git.status === 0, 'PIV_WORKSPACE_GIT_INIT_FAILED');
    const copy = (source, target) => {
      const st = lstatSync(source);
      requireCase(!st.isSymbolicLink(), 'PIV_WORKSPACE_GIT_INIT_FAILED');
      if (st.isDirectory()) {
        if (!manifest.directory(target)) {
          requireCase(reuse, 'PIV_WORKSPACE_CHANGED');
          reuse(target, 'directory');
        }
        for (const name of readdirSync(source)) copy(join(source, name), join(target, name));
      } else {
        requireCase(st.isFile() && st.size <= MAX_CREATION_BYTES, 'PIV_WORKSPACE_GIT_INIT_FAILED');
        if (!manifest.file(target, readFileSync(source))) {
          requireCase(reuse, 'PIV_WORKSPACE_CHANGED');
          reuse(target, 'file');
        }
      }
    };
    copy(join(scratch, '.git'), join(ctx.options.workspace, '.git'));
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}
