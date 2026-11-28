---
name: ux-copy
namespace: aiwg
platforms: [all]
description: Screen-keyed labels, instructions, validation, errors, empty states and voice/locale notes.
triggers:
  - ux.copy
  - ux copy
---

# UX copy

AIWG default for `ux.copy`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.copy.yaml`.
This is original AIWG guidance; optional method providers are call-only.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

One copy owner per screen; no second provider rewrites the same scope in this invocation.

## Work

1. Identify each screen, user action, voice constraints and supported locales.
2. Write exact labels, help, validation, success, error and empty-state text with recovery actions.
3. Check consistency, plain language, ambiguity and truncation; separate provisional explore copy from approved copy.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
