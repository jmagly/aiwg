# Antigravity (`agy`) direct-worker profile (B-OG-43, #2908)

The bundled `direct-shell` profile accepts `agy >=1.5.10 <1.7.0`, including
**1.6.5**. The upper bound leaves the next minor release for review because
the model inventory changed between 1.5 and 1.6. Passing this version check
does not enable dispatch. The registry ships a health adapter only, with
**unqualified** controls and degraded health coverage.

After upgrading, requalify approvals for Claude, Codex, or Muse worker profiles
that bind external audit controls (`audit.support: external`). The shared worker
planning and policy modules included in those approvals changed.

## Gemini models and effort

The adapter encodes effort in the model suffix. Worker planning and dispatch
require the configured and observed IDs to match the full `--model` value.
For Helium at `high` effort, use `gemini-helium-high`. A bare family name
or a `gemini-helium-low` pin cannot qualify for that effort.

The supported combinations come from the
reported `agy models` lists on 1.5.10 (#4348) and 1.6.5 (titan).

| Family | Supported release lines | Effort suffixes |
| --- | --- | --- |
| `gemini-4-neon` | Both | low, medium, high, xhigh |
| `gemini-4-hydrogen` | Both | low, medium, high, xhigh |
| `gemini-4-carbon` | 1.6.x | low, medium, high |
| `gemini-helium` | 1.6.x | low, medium, high, xhigh |
| `gemini-4-argon` | 1.5.x from 1.5.10 | low, medium, high, xhigh |

The catalog uses `gemini-4-neon-high` for reasoning, `gemini-4-neon-medium`
for coding and `gemini-4-hydrogen-low` for efficiency. All three appear in
both lists. Each role still needs local verification.

Although 1.6.5 help includes `--effort`, it gives no per-model guarantee.
Workers never emit it. They reject `none`, `max`, Carbon `xhigh`, unknown
IDs and both `gemini-pro-orchestrator-neon` and `gemini-pro-orchestrator`
because the listings show no matching suffix. The resolver and adapter
exclude Claude and Anthropic models even when `agy models` lists them.

## Direct invocation

`tools/ralph-external/lib/antigravity-adapter.mjs` sends one NDJSON user
message on stdin followed by EOF. The command has this form.

```sh
printf '%s\n' '{"event":"user","message":{"content":"Example brief"}}' |
  agy --input-format stream-json --output-format stream-json \
    --model gemini-4-neon-low --sandbox --disable-slash-commands
```

**The nested content field still needs live confirmation.** The #3005
smoke on 1.5.10 rejected `gemini-3-pro --effort low` and failed to decode
a string-valued `message` into `printmode.StreamInputUserMessage`.
That error establishes that an object is required. The manual probe below
checks whether agy accepts the candidate object from `buildAntigravityStdinFrame`.

## Fix round 1 (conductor-run LIVE argument-parse probes, 2026-10-11)

No login exists on the probe host, so **nothing reached a model**; only
the CLI's own argv/stream parser ran. These replaced round 0's incorrect
`--print`-based argv, which is broken on the real CLI:

- **A** `agy --print --output-format bogus-format </dev/null` -> `Error:
  --print took "--output-format" as its prompt, so the intended prompt
  was left as an argument and ignored. Attach the prompt to the flag
  (--print='your prompt') and move --output-format elsewhere on the
  command line.`
- **B** `agy --output-format bogus-format --print </dev/null` -> `flag
  needs an argument: -print`
- **C** `echo probe | agy --print= --output-format stream-json` -> `error:
  Error: empty prompt. Usage: agy --print "your prompt here"` AND a real
  stdout event: `{"event":"result","result":{"conversation_id":"","status":"ERROR","response":"","error":"Error: empty prompt. Usage: agy --print \"your prompt here\""}}`
- **D** `echo probe | agy --input-format stream-json --output-format
  stream-json` -> passes argument parsing, stops at `Error: authentication
  required. Run 'agy' to log in, then retry.`
- **E** `echo probe | agy --output-format stream-json` (no `--print`) ->
  the same authentication stop
- **F** `agy --print=x --input-format bogus --output-format stream-json`
  -> `Error: unknown --input-format "bogus" (want text or stream-json)`
  (flag validation happens before auth)

**A/B/C prove `--print` is unsafe and this profile now never emits it**:
it requires a value, swallows the following argv token when none is
attached, and still hard-errors on an explicit empty value. **D/E prove
`--input-format stream-json --output-format stream-json` passes argument
validation and reaches execution with no `--print` flag at all.** The
brief therefore travels as exactly ONE NDJSON line on stdin, never argv.

The earlier binary strings established `event` and `message` field names,
but not the type of `message`. Round 1 provisionally sent a string; #4348
proved that representation wrong on 1.5.10. The candidate builder now
JSON-encodes a nested content object so embedded newlines stay in one turn.

**C is also the first LIVE observation of the `result` event shape**:
`event:"result"`, nested `result.conversation_id`/`result.status`/
`result.response`/`result.error`. It is an ERROR-status terminal with NO
preceding `init` — so the adapter's strict parser does NOT require `init`
before a non-`SUCCESS` terminal, only before an affirmative `SUCCESS` one
(the still-carried-forward, not-independently-live-confirmed
`init -> step_update -> result` success sequence from
`tools/providers/antigravity-transport.mjs`/`worker-health.mjs`). **The
quoted C text proves the grammar only — it establishes NEITHER exit code
0 NOR a `SUCCESS` terminal**, and the adapter's parser still rejects it
(`status !== 'SUCCESS'`).

The shared `adapter-frame` stdin kind calls the installed adapter's pure
`buildWorkerStdinFrame(brief)` hook. It returns the exact one NDJSON line
from `buildAntigravityStdinFrame`, bounded to 1 MiB, delivered only on stdin
and closed at EOF. Both the launcher and shell framer reuse the installed
driver path; an unknown kind or missing hook is refused. The stdin control
remains unqualified until one authenticated smoke run confirms the envelope.

## Unchanged invariants

`--model` encodes both the model family and selected reasoning effort
for the supported Gemini IDs. `--effort` is never emitted. **Only the `read-only` sandbox contract is
accepted**: there is no evidence `--mode accept-edits` is scoped to
workspace-write only rather than a blanket approval, so `workspace-write`
is refused outright; `--dangerously-skip-permissions` and
`--remote-control` are never emitted. `--sandbox` (bare boolean) and
`--disable-slash-commands` are always emitted. `--print-timeout` is not
emitted: its documented default (0) already waits for the turn, and its
effect without `--print` is unverified.

**A bare headless run soft-denies, it does not hang or silently approve**
(changelog v1.1.3, strings-read). The exact stderr wording is **not**
evidenced, and stderr content is not passed to
`parseWorkerFinal`/`parseOutput` — so a soft-denied-but-"SUCCESS" turn is
an open, honestly-marked detection gap (`ANTIGRAVITY_SOFT_DENY_RISK_NOTE`
in the adapter), not a repaired one. **This quote by itself establishes
neither exit code 0 nor a SUCCESS terminal.**

## Authentication prerequisites

Probes D/E prove this CLI's non-interactive failure mode for missing auth
is `Error: authentication required. Run 'agy' to log in, then retry.` —
an **interactive Google-account login** under the default configuration.
The [official authentication guide](https://antigravity.google/docs/install/)
(reviewed 2026-10-26 for #3624) also documents `GEMINI_API_KEY`, provided
`~/.gemini/antigravity-cli/settings.json` sets `modelProvider` to `gemini`.
The key alone has no effect. Both session and worker lists retain this
confirmed variable. The earlier probes did not select that provider and do
not disprove key authentication. This documentation does not qualify the
version-bound worker profile or establish a successful authenticated
run. **The manual smoke run remains blocked until an operator configures
valid provider authentication on the target host.**

## Manual smoke run (candidate envelope; conductor confirmation required)

```sh
d=$(mktemp -d) && cd "$d" || exit 1
agy --version
agy models
MODEL="gemini-4-neon-medium"
printf '%s\n' '{"event":"user","message":{"content":"Reply with exactly: antigravity-smoke-ok"}}' \
  | agy --input-format stream-json --output-format stream-json \
    --model "$MODEL" --sandbox --disable-slash-commands \
    > out.jsonl 2> err.txt
code=$?
printf 'exit=%s\n' "$code"
cat out.jsonl
printf 'stderr-bytes=%s\n' "$(wc -c < err.txt)"
cat err.txt
```

### Reading the result

- **Exit code** — Check the `exit=` line printed from the saved `code`
  variable above. Only `exit=0` passes. After the block, `$?` reports the
  status of `cat err.txt`.
- **Reject the whole stream on any malformed line or unknown event**:
  every line of `out.jsonl` must be valid JSON with an `event` field of
  exactly `init`, `step_update`, or `result`.
- **The affirmative terminal `result` line**: exactly one line is
  `"event":"result"`, it is the LAST line, `result.status` is exactly
  `"SUCCESS"` (an `"ERROR"` status — live-confirmed shape above — is
  always a fail even with a well-formed result object), and
  `result.response` is present and non-empty, preceded by an `init` line.
- **`result.response` text**: should contain `antigravity-smoke-ok`.
- **Check stderr for a soft-deny notice too**: if stderr is non-empty,
  treat the run as unresolved/fail even if exit was 0 and the terminal
  line looks clean — per the soft-deny risk documented above, this quote
  establishes the behavior exists but not its exact wording.

Record the installed `agy --version` output, the command above, and the
pass/fail outcome (exit code + stream check + terminal `result` line
contents + stderr) on the tracking issue. This manual run is evidence
only; it never marks the registry profile as qualified for automated
dispatch.

Keep #3005 open until the exact direct probe yields
`init → step_update → result(SUCCESS)`, `antigravity-smoke-ok`, exit 0
and zero stderr bytes. Record the installed version with each result.
A 1.6.5 run cannot establish what happened on 1.5.10.
