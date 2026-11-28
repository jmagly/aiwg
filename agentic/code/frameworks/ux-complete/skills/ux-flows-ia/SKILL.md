---
name: ux-flows-ia
namespace: aiwg
platforms: [all]
description: Entry and exit points, journeys, navigation hierarchy, screen inventory and alternate paths.
triggers:
  - ux.flows-ia
  - ux flows ia
---

# Flows and information architecture

AIWG default for `ux.flows-ia`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.flows-ia.yaml`.
This is original AIWG guidance; optional method providers are call-only.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own navigation and journeys; edge-states owns detailed exceptional states.

## Work

1. Map the user goal from entry through success, abandonment and recovery.
2. Draw a text flow and navigation hierarchy with named screens and transitions.
3. Check back navigation, deep links and progress preservation; link exceptional states to ux.edge-states.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
