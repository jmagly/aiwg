---
name: ux-visual-direction
namespace: aiwg
platforms: [all]
description: Named palette values, type roles, spacing, layout sketch, signature element and tradeoffs constrained by existing tokens.
triggers:
  - ux.visual-direction
  - ux visual direction
---

# Visual direction plan

AIWG default for `ux.visual-direction`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.visual-direction.yaml`.
This is original AIWG guidance; optional method providers are call-only.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Create proposed tokens and layout only; design-system audits constraints, build owns implementation.

## Work

1. Read any ux.design-system audit before proposing tokens.
2. Specify palette values, typography roles, spacing, responsive layout and one signature element.
3. Explain contrast and hierarchy tradeoffs; explore named alternatives when requested. Write no product code; leave Gate B pending.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
