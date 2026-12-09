# Troubleshoot output modes

“Show why my selected voice had no effect, then restore only the settings I changed.”

## The selected mode has no visible effect

Run:

```bash
aiwg output-mode status
```

If the mode appears, confirm the actual skill, script, or provider adapter consumes `AIWG_OUTPUT_MODES_JSON`. Selection resolves and exports policy; it does not intercept arbitrary provider responses or rewrite stdout from an unaware script.

For one invocation, place wrapper modes before `--`:

```bash
aiwg run skill <name> --output-mode personal-syntax -- <skill-arguments>
```

## `Unknown output mode`

Check the ID and registry:

```bash
aiwg output-mode list
aiwg output-mode show <id>
```

Project profiles must be in `.aiwg/output-modes/`. Personal profiles must be in the `output-modes/` directory below `aiwg config path`. File extensions must be `.yaml`, `.yml`, or `.json`.

## A personal profile is not found

Do not assume the active directory is `~/.config/aiwg`. AIWG may use `AIWG_CONFIG`, an active provider runtime, `~/.aiwg`, or the XDG-compatible fallback. Locate it with:

```bash
aiwg config path
```

Then place the profile below that directory's `output-modes/` folder.

## Profile validation fails

The diagnostic names the file and invalid field. Common causes are:

- uppercase, spaces, or underscores in `id`;
- a missing required field;
- an unknown `kind`, `stage`, validation level, or protected-content class;
- duplicate IDs within the same project or user directory;
- `validated` without `validation.hook`;
- `conformance` without both `validation.hook` and `validation.standardVersion`;
- an extra field not defined by the schema.

Compare the profile with [the custom-profile guide](./custom-output-modes.md) and [the schema](https://github.com/jmagly/aiwg/blob/main/agentic/code/addons/voice-framework/schemas/output-mode-profile.schema.json).

## Two modes conflict

`aiwg output-mode status` validates the entire effective stack. Two modes of the same non-voice kind cannot compose. Multiple voice modes require `mergeStrategy: weighted-voice`. A profile may also declare an explicit `conflicts` entry.

Session state can conflict with a proposed project mode. Clear the session state, then retry only if the project combination is itself valid:

```bash
aiwg output-mode clear --scope session
aiwg output-mode enable <id> --scope project
```

AIWG validates proposed session and project stacks before saving them. A failed enable or disable operation leaves the previous state intact.

## A required mode is missing

If a profile declares `requires`, enable every listed ID in the effective stack. Requirements are not selected automatically.

```bash
aiwg output-mode show <id>
aiwg output-mode status --output-mode <required-id> --output-mode <id>
```

## Mandatory validation cannot run

A `validated` or `conformance` profile must declare a hook, and the consumer must map that ID to an implemented validator. AIWG never executes a hook value as a shell command. Add the allowlisted validator integration or reduce the profile to `advisory` without making a validation or conformance claim.

## Protected content causes a failure

The transformer removed, altered, or duplicated an opaque placeholder. Adjust the transform prompt or deterministic rewriter so every placeholder is returned exactly once. Add a regression case containing the affected literal class.

Protected spans are restored exactly; the mode cannot intentionally reformat code, commands, citations, quotations, identifiers, or machine-readable blocks while those classes are protected.

## Reset to unaltered output

```bash
aiwg output-mode clear --scope session
aiwg output-mode clear --scope project
aiwg output-mode status
```

The final status should report `Effective output mode: unaltered` and `No transformations active.`

## Restore a prior profile without losing unrelated settings

“Temporarily try this voice, then restore my previous writer and keep my channel.”

Record `aiwg output-mode status` before changing selections. Disable a conflicting
voice explicitly before enabling another. To roll back, disable only the temporary
voice in the scope you changed, then re-enable the prior ID in its original scope.
`clear` removes every selection in that scope; use it only when that is intended.
Invocation selections expire with the call. Clearing settings does not undo saved
text edits, accepted learning or migrations; use their separate undo receipts.
The [packaged smoke](quickstart.md#run-the-packaged-examples) verifies no-op rollback.

## Proofreading rewrote more than the authorized span

“Apply only typo-1 and preserve everything else.”

Use a `proofread-only` brief and `aiwg writing proofread --brief proofread-brief.json
--profile smoke-writer --correction typo-1 --output reviewed.txt` from the quickstart.
No `--correction` selects all listed author-authorized corrections. A voice rewrite
requires a separate operation and final review. The command never runs a model.

## `voice-apply` will not run, or MCP did not rewrite text

`voice-apply` is an instructional skill, without a `run skill` entrypoint. Inspect it
at `$AIWG_ROOT/agentic/code/addons/voice-framework/skills/voice-apply/SKILL.md`
as shown in the quickstart. Its Python loader only exports profiles. MCP writer
resources only return scoped metadata or shared profiles. Neither is a generation
adapter. Use an explicit participating callback or prompt handoff; see the
[consumer limits](rollout.md). JSON/tool/protocol output remains unchanged.

## Evaluation evidence became stale

“Which author/channel/model slices need re-evaluation after this template change?”

```sh
aiwg writing evaluate --input study.json --current current.json --json
```

The report's `reevaluation.slices` names affected slices and model/profile/template
change or missing-identity reasons. `reevaluation.gaps` reports unpinned stimuli;
legacy records have `evaluation-snapshots-not-supplied`. Missing current pins never
mean fresh evidence. This read-only check remains advisory, even for stale slices;
there is no fail-on target. Follow the [snapshot contract](independent-evaluation.md#change-trigger)
and collect new evidence before widening coverage. A current hash is not a quality verdict.
