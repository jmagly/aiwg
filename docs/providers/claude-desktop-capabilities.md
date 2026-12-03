# Claude Desktop capability overlay

Claude Desktop's Code tab keeps provider identity `claude` and capability base
`claude-code`. The `surfaces.claude-desktop` overlay resolves against that base;
it does not add a deployment adapter or a provider id. Chat/Cowork, web, SSH,
WSL and cloud sessions do not automatically inherit the Desktop overlay.

`getProviderCapabilities('claude', 'desktop')` and
`getProviderCapabilities('claude-code', 'claude-desktop')` select the same row.
Omitting the surface returns the base. Exact overlay ids take precedence over
runtime names. Unknown or ambiguous runtime names return the base. Nested
objects merge by key, arrays replace, and explicit false/null values replace
inherited values. Resolution never mutates the matrix. Base rows retain their
order; overlays follow their base sorted by id.

`aiwg runtime-info --capabilities` renders separate Claude Code and Claude
Desktop rows. JSON keeps `providers` as base rows and adds `resolved_rows`, keyed
by provider or `provider/surface`. Provider-specific queries resolve the current
runtime surface from the shared provider resolver. Feature queries include the
resolved rows. Steward uses the same overlay resolver.

## Evidence and limits

This change uses the checked-in
assessment evidence (`$AIWG_ROOT/docs/planning/claude-desktop-provider/assessment-and-issue-plan.md`, section 2, not published on the docs site),
recorded on 2026-09-21, and its official
[Desktop documentation](https://code.claude.com/docs/en/desktop) and
[scheduled-task documentation](https://code.claude.com/docs/en/desktop-scheduled-tasks)
links. No live verification or network access was performed. Support describes
the recorded product surface, subject to account, permission and environment
availability; it does not qualify a worker or enable a new writer.

The seven added feature booleans default to false and emulation defaults to null
for every base provider. Desktop's supported values carry `feature_evidence`.
Artifact tools and comments were observed; publish/read/update and shared DB
semantics remain unverified. Preview servers and the browser pane are documented;
auto-verify guarantees remain unverified. Cross-session messaging includes the
`crossSessionInbound` setting. Remote execution describes cloud/SSH/WSL choices,
not verified deployment paths or runtime markers for those environments.

The interaction overlay inherits `AskUserQuestion` and records `ReportFindings`,
widget and artifact elicitation as **unverified**: the repository has no tool
contracts establishing those paths. Output widgets and observed Artifact tools
alone do not establish an elicitation API.

## Scheduling contracts

The existing `cron` boolean remains a compatibility summary. Consumers needing
lifecycle guarantees must use `scheduling`, including its per-backend sources.

| Backend | Minimum | Lifetime and missed runs | Triggers |
|---|---|---|---|
| Session `/loop` / CronCreate | Unverified | Session only; awake machine; no durable catch-up | Schedule |
| Desktop local task | 1 minute | App open and machine awake; exactly one catch-up per task for missed windows | Schedule |
| Cloud routine | 60 minutes | Survives app closure and machine off; catch-up semantics unverified | Schedule, API calls, GitHub events |

The Desktop overlay inherits the session backend and adds the local and cloud
backends. The runtime summary prints these contracts rather than treating all
three as interchangeable durable cron.

## ADR: Desktop daemon tier — Proposed

**Status: Proposed.** Introduce `daemon_tier: scheduled` for the Desktop overlay.
Keep `claude-code.daemon_tier: unsupported`, `daemon: false`, and all other
provider tiers unchanged. The alternative `native` would conflate bounded
provider-owned scheduled jobs with resident daemon lifecycle and supervision.

Desktop local tasks and cloud routines provide background execution with
specific availability constraints. The `scheduled` tier expresses that narrower
contract; it does not advertise a resident AIWG daemon, IPC, file watching,
continuous supervision, or a new CLI command. `daemonCapableProviders()` remains
restricted to the existing `native` tier. Consumers must explicitly opt into the
scheduling contracts before routing background work.

The matrix carries the proposed tier as metadata, without enabling execution.
Promoting it to resident `native` would require separate lifecycle evidence and
consumer changes. See the [daemon guide](../daemon-guide.md#claude-desktop-background-scheduling).
