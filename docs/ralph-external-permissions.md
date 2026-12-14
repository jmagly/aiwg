# External loop permissions

External loop sessions add no permission or sandbox bypass by default.
`--dangerous` explicitly enables the provider's documented bypass for sessions.
The loop configuration, launcher registry and `session-attempt.json` record the
choice. Resume of a dangerous run requires `--dangerous` again; omission refuses
the resume before another session starts. Analysis does not inherit bypass.

| Provider | Session default | Analysis |
| --- | --- | --- |
| Claude | `--permission-mode dontAsk`, prompts disabled | Read/Glob/Grep only; MCP disabled |
| Codex | `-s workspace-write -c approval_policy="never"` | `-s read-only -c approval_policy="never"` |
| Factory | `--auto low` | No `--auto` (recorded read-only default) |
| OMP | `--approval-mode write` | `--approval-mode always-ask --no-tools` |
| Muse | Native sandbox default | `--disable-write --disable-shell`; enforcement coverage remains unconfirmed |
| OpenCode, Pi, DeepSeek Harness (`dsh`) | Tool settings apply | Tool settings apply |

AIWG prints one plain line at startup for providers/scopes where it cannot
enforce approvals. They remain usable, with no additional bypass flag.
`--dangerous` is rejected for OpenCode, Pi and DeepSeek Harness because no bypass
control is confirmed. Supported session bypasses are Claude's
`--dangerously-skip-permissions`, Codex's
`--dangerously-bypass-approvals-and-sandbox`, Factory's
`--skip-permissions-unsafe`, OMP's `--approval-mode yolo` and Muse's `--yolo`.

The flag sources are the existing direct profiles in
[codex-direct.md](providers/codex-direct.md),
[factory-direct.md](providers/factory-direct.md),
[omp-direct.md](providers/omp-direct.md),
[muse-ralph-exec.md](providers/muse-ralph-exec.md), and the Claude worker adapter.
OMP may require interaction for exec-tier tools under `write`; no complete
headless exec approval resolution is confirmed.

Factory ends its session as soon as a command needs more permission than
`--auto low` gives, such as `git push`. Keep those steps out of the loop and do
them yourself, or pass `--dangerous` if you accept the risk.

Checked live on 2026-12-13 without `--dangerous`:

- Codex 0.172.0: a loop created a file in its own folder, and a write outside it
  was refused.
- Factory droid 1.0.0 with `--auto low`: created a file in its own folder, and
  `git push` was refused. This ran droid directly with the loop's flags, because
  the loop does not pass API keys from your environment to the tool. Log in to
  Factory before you start a loop.

The automated tests check which flags are passed, not how each tool enforces them.
