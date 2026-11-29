---
name: ux-copy
namespace: aiwg
platforms: [all]
description: Screen-keyed labels, instructions, validation, errors, empty states and voice/locale notes.
triggers:
  - ux.copy
  - ux copy
---

# Interface copy

AIWG default for `ux.copy`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.copy.yaml`.

Source: Intent `articulate` 1.7.4 (CC0 1.0; courtesy credit Ghaida Zahran)
and Design `ux-copy` 1.2.0 (Apache-2.0; Copyright Anthropic). See `$AIWG_ROOT/agentic/code/frameworks/ux-complete/NOTICE`.
Changed: pattern list condensed; voice method kept; connector instructions removed.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

One copy owner per screen; no second provider rewrites the same scope in this invocation. Flows own sequence, and information architecture owns navigation structure.

## Depth

- **quick**: exact strings for one screen: actions, errors, empty, and confirmation. Note the voice constraint you were given.
- **standard**: the flow's voice principles, tone by situation, and the strings for each step.
- **full**: add a small content model (limits, truncation, reuse across surfaces) and locale notes. Do not invent translations.

## Method

Write the user's action, not the system's. "Save changes" rather than
"Submit". A destructive action names the object and the consequence.

An error says what happened, why it matters when the stakes are not obvious,
and what to do. If the person cannot fix it, say so. An empty state says
what this place is, why it is empty, and the first action. Distinguish first
use, no results, cleared work, and a failed load.

Confirmation titles name the action. Buttons name the choice, not "OK".
Placeholders show a format example; the label carries the field name.
Tooltips add help; they do not hide required instructions. Success names
what changed. Loading names the work in progress when the wait is noticeable.

For standard and full, state voice as a few principles with a boundary
("direct, including when declining, not casual"). Tone may shift for success,
error, warning, and instruction; voice does not. Use the same term for the
same object. Prefer plain sentences. Record character limits and what truncates.
For locales in scope, note idioms to avoid and where text will grow. Mark
explore copy as provisional until the direction is approved.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
