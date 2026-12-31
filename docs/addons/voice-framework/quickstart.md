# Voice framework quickstart

“Use my approved writer profile for this article. Keep the experimental qualifier,
show proposed changes, and leave publication approval with me.”

“Proofread only the typo I authorized. Do not rewrite my voice.”

“Try this voice for one request, then restore my previous profile.”

Voice use is opt-in. Ask the `voice-apply` or `output-mode-guide` skill to inspect
the profile, use the same supported facts, and review final prose. Presets supply
register guidance; an author-approved writer sidecar supplies personal preferences.
Neither identifies authorship or guarantees quality. See the [rollout matrix](rollout.md):
all five channels are available to participating consumers, with **no qualified slices**.

> **First time using AIWG?** Begin with [Install, Connect, and Verify](https://github.com/jmagly/aiwg/blob/main/docs/getting-started/install-connect-verify.md).

## Run the packaged examples

Set `AIWG_ROOT` to the installed **aiwg package directory** (the directory containing
`package.json` and `agentic/`). These examples require Node 24+ and Python 3 for the
legacy profile loader. The smoke script creates its own temporary HOME, config,
project and session files, runs the commands below, checks before/after output,
reads MCP resources through the packaged stdio server, and cleans up afterward:

```sh
node "$AIWG_ROOT/agentic/code/addons/voice-framework/examples/offline-smoke.mjs"
```

It uses synthetic facts and a deterministic local transformation callback. It does
not call a model, contact human judges, publish, or measure live-model cost/latency.
CLI proofreading changes `The adpater` to `The adapter`; the five channel API
callbacks change `Use the preview.` to `Try the preview.` and check final output.
The fixture reviewer accepts only that exact change; it is not semantic qualification.

## CLI reference: one request, session and project

For a disposable walkthrough in a POSIX shell, copy the shipped examples:

```sh
voice_demo=$(mktemp -d)
export HOME="$voice_demo/home" XDG_CONFIG_HOME="$voice_demo/xdg"
export XDG_DATA_HOME="$voice_demo/data" AIWG_CONFIG="$voice_demo/config"
export TMPDIR="$voice_demo/tmp" AIWG_SESSION_ID=voice-demo
mkdir -p "$TMPDIR" "$voice_demo/project"
cd "$voice_demo/project"
cp "$AIWG_ROOT/agentic/code/addons/voice-framework/examples/"*.json .
aiwg writer-profile import writer.json --revision 0
aiwg writer-profile inspect smoke-writer
aiwg output-mode show writer-smoke-writer
aiwg output-mode status --output-mode writer-smoke-writer --output-mode channel-article
aiwg output-mode enable writer-smoke-writer --scope session
aiwg output-mode enable channel-article --scope project
aiwg output-mode status
```

Run this in a separate shell so temporary environment settings do not replace your
normal shell settings. Import does not activate the profile. The invocation `status`
command inspects a temporary selection; it does not persist it or transform prose.
A participating callback can pass `invocationModes: ['writer-smoke-writer']` to the
package API for one operation, as the smoke script demonstrates. A provider or
script must explicitly consume exported instructions to apply a selected mode.

Session state is workspace-specific, keyed by `AIWG_SESSION_ID` (or `default` when
omitted), and stored in the temporary directory. Use a distinct ID for each intended
session; it is not automatically bound to a chat window. Project selection persists
until changed. Neither selection mechanism changes publisher permissions.

## CLI reference: plans and proofread-only

```sh
aiwg writing plan --brief channel-brief.json --profile smoke-writer --channel article
aiwg writing plan --brief channel-brief.json --profile smoke-writer --channel social
aiwg writing plan --brief channel-brief.json --profile smoke-writer --channel email
aiwg writing plan --brief channel-brief.json --profile smoke-writer --channel engineering
aiwg writing plan --brief channel-brief.json --profile smoke-writer --channel conversation
aiwg writing proofread --brief proofread-brief.json --profile smoke-writer --correction typo-1 --output reviewed.txt
```

`plan` writes structured planning data and a receipt, without generating prose.
`proofread` requires `operation: "proofread-only"` and applies exact authorized
corrections; it does not voice-rewrite. Repeated `--correction` selects a subset;
omitting it selects all listed corrections. `--output` requires a new path allowed
by project artifact policy. Canonical output and the receipt are written first.
Returned `publicationApproval: false` and pending author acceptance preserve the
publication boundary. A failed optional export can leave canonical artifacts.

For the shipped synthetic evaluation records (not collected human outcomes):

```sh
aiwg writing evaluate --input study.json --calibration calibration.json --current current.json --json
```

This checks the analysis and freshness interface. The fixture has intentionally
unpinned stimuli, so its gaps remain visible. See [the change trigger](independent-evaluation.md#change-trigger).

## Skill and MCP reference

Ask: “Apply smoke-writer to this conversation, preserve the supplied brief, and show
changes for review.” Use [voice-apply](https://github.com/jmagly/aiwg/blob/main/agentic/code/addons/voice-framework/skills/voice-apply/SKILL.md) as instructions.
It has no `aiwg run skill voice-apply` entrypoint. Inspect its actual instructions
and run the legacy loader separately when needed:

```sh
cat "$AIWG_ROOT/agentic/code/addons/voice-framework/skills/voice-apply/SKILL.md"
python3 "$AIWG_ROOT/agentic/code/addons/voice-framework/skills/voice-apply/scripts/voice_loader.py" --profile technical-authority --format json
```

The loader exports a numeric profile; it does not transform prose. Its minimal YAML
fallback is limited; use a full YAML parser or the TypeScript writer path for complete
YAML semantics. For actual reviewed transformations use the existing package API
`applyWritingChannel` with explicit `transform` and `runtime.validateFinal` callbacks,
as in the smoke script. Unsupported consumers receive an instruction export.

Start the existing MCP stdio server from the target project:

```sh
aiwg mcp serve
```

In an MCP client use `resources/read` with these request parameters:

```json
{"uri":"aiwg://writer-profiles/catalog"}
```

```json
{"uri":"aiwg://writer-profiles/project/smoke-writer"}
```

The catalog supplies scoped identifiers. Explicit profile reads apply shared export
policy; private sample text is unavailable. These resources do not select modes,
generate prose or approve publication. The smoke script demonstrates actual client
calls; there is no dedicated MCP voice-generation or rollback tool.

## Exceptions and rollback

“Keep this required phrase and command exact; do not rewrite JSON or tool output.”

Use brief exclusions and channel `requiredLiterals`/`limitationPlacements` for exact
content. Structured output stays unchanged unless a consumer explicitly selects a
prose field. Uncertain final review retains the original. To allow a deliberate
campaign repeat, use the documented `<!-- voice:allow-repeat -->` marker in the
[writing workflow guide](writing-workflows.md); it does not exempt factual checks.

Record the prior stack with `output-mode status` before changing it. Remove only
the additions you made, then re-enable any prior profile you explicitly disabled:

```sh
aiwg output-mode disable channel-article --scope project
aiwg output-mode disable writer-smoke-writer --scope session
aiwg output-mode status
```

For a deliberately empty-stack reset in the disposable walkthrough:

```sh
aiwg output-mode clear --scope session
aiwg output-mode clear --scope project
aiwg output-mode status
```

The final output is `Effective output mode: unaltered` and `No transformations active.`
Clearing settings affects future operations; it does not undo already accepted text.
Use revision-review undo, learned-preference undo or migration rollback separately
with their matching revision/hash artifacts. See [writing workflows](writing-workflows.md),
[troubleshooting](output-mode-troubleshooting.md), and [evaluation](independent-evaluation.md).
