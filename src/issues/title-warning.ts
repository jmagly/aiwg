// Advise about Gitea title stripping without changing drafts or policy decisions.
import type { AiwgConfig } from '../config/aiwg-config.js';
import { resolveTrackerAuthority } from '../tracker/capability-protocol.js';
import { readGitRemoteUrls } from '../tracker/project-inputs.js';

export async function warnIssueTitle(title: unknown, config: AiwgConfig | null, cwd: string): Promise<void> {
  if (typeof title !== 'string' || !/<[^<>\r\n]+>/.test(title) || config?.remotes?.issue_tracker === 'local') return;
  let authority = resolveTrackerAuthority(config);
  if (authority.provider === 'unknown' && config) {
    authority = resolveTrackerAuthority(config, await readGitRemoteUrls(cwd));
  }
  if (authority.provider === 'gitea') {
    console.warn('Title warning (Gitea): angle-bracket text (<...>) may be stripped from issue titles. '
      + 'Replace angle brackets with backticks or plain wording (for example, .captures-RUN).');
  }
}
