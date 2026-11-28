---
name: ux-edge-states
namespace: aiwg
platforms: [all]
description: Per-screen loading, empty, error, offline, permission, partial-success and recovery state inventory.
triggers:
  - ux.edge-states
  - ux edge states
---

# Edge states

AIWG default for `ux.edge-states`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.edge-states.yaml`.
This is original AIWG guidance; optional method providers are call-only.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own exceptional behavior; copy owns wording and build implements approved states.

## Work

1. Enumerate loading, first-use, empty, failure, offline, permission and partial-success states.
2. For each applicable state specify trigger, visible response, available actions and preserved data.
3. Mark non-applicable states with reasons and identify retry, cancel and recovery paths.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
