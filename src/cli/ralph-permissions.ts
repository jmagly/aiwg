// Share external-loop permission flags and capability notices across launch paths.
export interface RalphPermissionProfile {
  session: readonly string[];
  analysis: readonly string[];
  bypass: readonly string[];
  uncontrolled: readonly string[];
}

// Sources: docs/providers/{codex-direct,factory-direct,omp-direct,muse-ralph-exec}.md
// and the Claude direct worker profile. Unknown controls remain tool-owned.
const toolOwned: RalphPermissionProfile = { session: [], analysis: [], bypass: [], uncontrolled: ['session', 'analysis'] };
const profiles: Record<string, RalphPermissionProfile> = {
  opencode: toolOwned, pi: toolOwned, 'deepseek-harness': toolOwned,
  claude: {
    session: ['--permission-mode', 'dontAsk', '--permission-prompts', 'none'],
    analysis: ['--permission-mode', 'dontAsk', '--permission-prompts', 'none',
      '--tools', 'Read,Glob,Grep', '--allowedTools', 'Read,Glob,Grep',
      '--disallowedTools', 'Agent,Task,Bash,PowerShell,REPL,Edit,Write,NotebookEdit,WebFetch',
      '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--disable-slash-commands'],
    bypass: ['--dangerously-skip-permissions'], uncontrolled: [],
  },
  codex: {
    session: ['-s', 'workspace-write', '-c', 'approval_policy="never"'],
    analysis: ['-s', 'read-only', '-c', 'approval_policy="never"'],
    bypass: ['--dangerously-bypass-approvals-and-sandbox'], uncontrolled: [],
  },
  factory: {
    session: ['--auto', 'low'], analysis: [],
    bypass: ['--skip-permissions-unsafe'], uncontrolled: [],
  },
  omp: {
    session: ['--approval-mode', 'write'],
    analysis: ['--approval-mode', 'always-ask', '--no-tools'],
    bypass: ['--approval-mode', 'yolo'], uncontrolled: [],
  },
  muse: {
    session: [], analysis: ['--disable-write', '--disable-shell'],
    bypass: ['--yolo'], uncontrolled: ['analysis'],
  },
};

export function ralphPermissionProfile(provider: string): RalphPermissionProfile {
  // `claude-direct` and its siblings run the same tool as their base adapter.
  const profile = profiles[provider.replace(/-direct$/, '')] ?? toolOwned;
  return { session: [...profile.session], analysis: [...profile.analysis],
    bypass: [...profile.bypass], uncontrolled: [...profile.uncontrolled] };
}

export function validateRalphDangerous(provider: string, dangerous = false): void {
  if (dangerous && !ralphPermissionProfile(provider).bypass.length) {
    throw new Error(`--dangerous is unsupported for ${provider}: no confirmed permission bypass flag.`);
  }
}

export function ralphPermissionArgs(provider: string, options: { dangerous?: boolean }, analysis = false): string[] {
  const profile = ralphPermissionProfile(provider);
  // Analysis never inherits the session's bypass election.
  if (analysis) return [...profile.analysis];
  validateRalphDangerous(provider, options.dangerous);
  return [...(options.dangerous ? profile.bypass : profile.session)];
}

export function requireRalphResumeOptIn(previousDangerous: boolean, dangerous = false): void {
  if (previousDangerous && !dangerous) {
    throw new Error('Earlier run used --dangerous. Pass --dangerous again to resume; permission bypass is never inherited silently.');
  }
}

export const RALPH_PERMISSION_HELP = `Permission bypass is off by default. --dangerous opts sessions into a confirmed
provider bypass; unsupported providers reject it. Analysis never inherits bypass.
Resume of an earlier dangerous run requires --dangerous again.
Tools without confirmed controls use their own settings; AIWG prints the affected
provider and scope at loop start: ${Object.entries(profiles).filter(([, profile]) => profile.uncontrolled.length).map(([name, profile]) => `${name} (${profile.uncontrolled.join('/')})`).join(', ')}. These settings do not establish isolation.`;
