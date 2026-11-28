---
name: ux-wireframes
namespace: aiwg
platforms: [all]
description: Text wireframes for each screen with hierarchy, component placement, transitions and state variants.
triggers:
  - ux.wireframes
  - ux wireframes
---

# Wireframes

AIWG default for `ux.wireframes`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.wireframes.yaml`.
This is original AIWG guidance; optional method providers are call-only.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own screen structure; flows-ia owns navigation and visual-direction owns styling.

## Work

1. Turn the approved journey into named screens with text wireframes.
2. Specify hierarchy, grouping, primary/secondary actions and narrow/wide layout behavior.
3. Annotate transitions and state variants; reuse existing components and keep styling with ux.visual-direction.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
