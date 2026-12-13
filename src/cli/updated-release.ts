// Continue an update in the release it just installed, never with this process's old modules.
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { deploymentAuthorized } from './deployment-authorization-context.js';
import { continuationArgs, type UpdateCommand } from './update-continuation.js';
import type { HandlerResult, ScriptRunner } from './handlers/types.js';

/** Changes when the installation is replaced or rebuilt, including a same-version rebuild. */
export function installationFingerprint(root: string): string {
  return ['package.json', 'dist/src/cli/router.js'].map(file => {
    const target = path.join(root, file);
    try {
      const { ino, mtimeMs, size } = statSync(target);
      const version = file === 'package.json' ? JSON.parse(readFileSync(target, 'utf8')).version : '';
      return [file, ino, mtimeMs, size, version].join(':');
    } catch { return `${file}:unavailable`; }
  }).join('|');
}

export async function continueInUpdatedRelease(
  runner: ScriptRunner, command: UpdateCommand, args: string[],
): Promise<HandlerResult> {
  const next = `aiwg ${continuationArgs(command, args).join(' ')}`;
  // The approval covered the release that was reviewed and cannot leave this process.
  if (deploymentAuthorized()) {
    return { exitCode: 1, message: `AIWG was updated, but nothing was re-deployed: the approval covered the previous release. Review and approve: ${next}` };
  }
  const result = await runner.run('bin/aiwg.mjs', continuationArgs(command, args));
  return result.exitCode === 0 ? { exitCode: 0 }
    : { exitCode: result.exitCode, message: `AIWG was updated, but re-deployment did not finish. Retry with: ${next}` };
}
