---
name: ux-a11y-design
namespace: aiwg
platforms: [all]
description: Design decisions and gaps for semantics, contrast, labels, keyboard order, errors, motion and alternatives.
triggers:
  - ux.a11y-design
  - ux a11y design
---

# Design-time accessibility

AIWG default for `ux.a11y-design`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.a11y-design.yaml`.
This is original AIWG guidance; optional method providers are call-only.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own design-time review only; ux.a11y-live owns runtime evidence and cannot be replaced by this checklist.

## Work

1. Review hierarchy/landmarks, contrast, focus order, labels, target sizes and error announcements.
2. Specify keyboard interactions, alternatives to visual cues, reduced motion and assistive text.
3. Record decisions, unresolved risks and required runtime checks; this design review cannot establish a live pass.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
