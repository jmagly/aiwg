# Ordinary-session Claude Code authorization hook (#4978)

`aiwg config authorization check` alone is advisory in ordinary sessions: the
caller supplies its descriptor and the command cannot bind a later tool call.
Claude Code has an opt-in gate on the actual `PreToolUse` event. In an existing
HITL policy, set:

```bash
aiwg config set --project authorization.hitl.sessionHook true
```

This uses the existing config schema and policy-write review path. The optional
boolean defaults to false; it does not require a new profile or command. Then
deploy again so Claude Code gets the hook:

```bash
aiwg use all --provider claude
```

The hook is registered only where the policy enables it, because it asks for
review when it fails. Check that `.claude/settings.json` lists
`aiwg-authorization` under `PreToolUse`. After setting the switch to false, the
next deploy removes the registration. If the policy cannot be read, the
current registration stays as it is.

An enabled enclosing policy also activates the gate in members; a member cannot
disable it by setting its own switch to false. Set it to false in all governing
layers to turn it off.

The gate reuses role-worker file parsing, `canonicalHitlAction` and
`checkHitlAuthorization`. The initial surface is push, merge, tracker writes,
deletion (including outside the workspace), and protected policy-file writes.
Shell detection is deliberately conservative: chained/substituted, quoted,
escaped, `sh -c`, `env`, `git -C` and unknown git-alias forms ask. Tracker CLI
forms, shell deletion and unbounded shell file mutations also ask, even when a
portion looks harmless. Joining streams (`2>&1`), discarding output to
`/dev/null` and package installs do not ask by themselves. Unrelated unknown
commands continue through native permissions; this is not a general shell interpreter. An opaque user-defined
executable or alias with no gated-action spelling cannot be classified here.

Each classified call binds a SHA-256 digest of the full tool name, all input
fields and canonical working directory. No model-supplied impact, approval or
digest is accepted. No native approval is cached or converted into a grant.
A changed input or working directory is checked again; an old receipt cannot
authorize its digest. The hook does not capture or broaden native approvals.
Choose the harness's one-call approval when authorizing only one invocation;
operator-created persistent native permission rules remain harness policy.

`auto-authorized` produces no hook decision, leaving normal platform permissions
in effect. Every other gated result returns Claude's `permissionDecision: ask`
with a short reason, never `allow` or silent denial. Parsing, configuration,
runtime lookup/import, checker, timeout and deployed-script integrity failures
also ask. The adapter bounds stdin and runtime work to four seconds. Failure to
launch Node or a harness that disables/ignores hooks cannot be intercepted by
the hook itself. In noninteractive or permission-bypass modes the harness may
refuse or suppress prompts; use normal interactive permission handling for this
feature. Disabling the switch leaves valid calls silent with a working runtime.

Only Claude has an adapter for this ordinary-session gate. The capability
distinction below is based on repository adapters, not a claim that other
harnesses lack pre-tool hooks:

| Provider | Existing repository surface | This ordinary-session check |
| --- | --- | --- |
| Claude Code | `claude-hook-definitions.ts`: `PreToolUse` registration | Enforced when the hook is installed, enabled and honored |
| Codex | `codex-translator.ts`: `PreToolUse`, with separate saved hook/project trust | Advisory; no adapter for this gate |
| Factory | `factory-translator.ts`: canonical event shims; managed session/prompt hooks | Advisory; no adapter for this gate |
| Copilot | `copilot-translator.ts`: conservative `pre_tool_use` mapping | Advisory; no adapter for this gate |
| Hermes | `hermes-translator.ts`: Python `pre_tool` mapping | Advisory; no adapter for this gate |
| Grok Build | `grok-build-translator.ts`: `PreToolUse`; only explicit denial blocks, failures fail open | Advisory; no ask/failure adapter for this gate |
| Antigravity | `antigravity-translator.ts`: `PreToolUse` mapping | Advisory; no adapter for this gate |
| Cursor | `cursor-translator.ts`: prompt discovery only | Advisory; no blocking pre-tool mapping in this bridge |
| Muse / Pi | Separate role-worker hooks / native edit consumer | Those existing consumers retain enforcement; this ordinary-session switch is advisory |
| Other context-only integrations | No registered adapter for this gate in `hook-bridge/index.ts` | Advisory; native permissions remain authoritative |

Translator sources are under `src/smiths/hook-bridge/`; Claude definitions are
under `src/extensions/`. This hook is independent of `aiwg-permissions` (#4981).
Role-worker allow/deny behavior is unchanged.

## Live check

Run on 2026-12-13 with Claude Code 2.1.346 in a disposable project with a local
remote. `git push` was already allowed in Claude Code's own permissions.

| Gate | Command | Result |
| --- | --- | --- |
| On | `git push origin main` | Stopped for review; the remote did not change |
| On | `git status 2>&1` | Ran |
| Off, deployed again | `git push origin main` | Ran; the hook was no longer registered |

These were noninteractive runs, where Claude Code refuses a call that needs a
prompt. An interactive session shows the prompt instead.
