/** Canonical script/event identities shared by installation, loaders and diagnostics. */
export const CLAUDE_HOOK_SCRIPTS: ReadonlyArray<{
  file: string;
  events: Readonly<Record<string, string | undefined>>;
}> = [
  { file: 'aiwg-authorization.cjs', events: { PreToolUse: undefined } },
  { file: 'aiwg-permissions.cjs', events: { PermissionRequest: undefined } },
  { file: 'aiwg-session.cjs', events: { SessionStart: undefined } },
  { file: 'aiwg-prompt-discovery.cjs', events: { UserPromptSubmit: undefined } },
  { file: 'aiwg-trace.cjs', events: { SubagentStart: 'start', SubagentStop: 'stop' } },
];

export const CLAUDE_HOOK_EVENTS = CLAUDE_HOOK_SCRIPTS.flatMap(({ file, events }) =>
  Object.entries(events).map(([event, argument]) => ({
    event, id: file.replace(/\.cjs$/, ''), relative: `.claude/hooks/${file}`,
    args: argument ? [argument] : [],
  })));
