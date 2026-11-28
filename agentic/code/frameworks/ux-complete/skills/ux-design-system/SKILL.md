---
name: ux-design-system
namespace: aiwg
platforms: [all]
description: Inventory of supplied tokens/components, reuse decisions, inconsistencies and constraints for the visual plan.
triggers:
  - ux.design-system
  - ux design system
---

# Design-system audit

AIWG default for `ux.design-system`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.design-system.yaml`.
This is original AIWG guidance; optional method providers are call-only.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Audit and constrain existing tokens; visual-direction proposes additions and build implements them.

## Work

1. Inventory supplied tokens, components, states and usage guidelines; record absent sources.
2. Compare the requested UI with existing primitives and list reuse, gaps and inconsistent usage.
3. Return constraints and proposed exceptions for review before ux.visual-direction; do not silently replace the system.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
