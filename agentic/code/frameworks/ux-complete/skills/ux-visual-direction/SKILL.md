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

Source: original AIWG guidance. frontend-design is call-only when a registered
provider exposes `frontend-design:frontend-design`. This skill does not copy
or adapt that content. See `$AIWG_ROOT/agentic/code/frameworks/ux-complete/NOTICE`.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Create proposed tokens and layout only; design-system audits constraints, build owns implementation.

## Depth

- **quick**: bind the screen to existing tokens. Propose a new token only for a named gap.
- **standard**: a direction for the flow: color roles, type roles, spacing, layout regions, and one signature element.
- **full**: the standard direction plus the tradeoff against an alternative, and the contrast pairs the design must meet. Still no product code.

## Method

Read any `ux.design-system` audit first. Reuse its tokens. Where a token is
missing, propose a named role (surface, text, action, danger) and a value,
and mark it as a proposal until the system review accepts it.

Specify type as roles (title, body, label, meta) with size, weight, and line
height. Specify spacing as a short scale the layout actually uses. Sketch
layout as regions and their order from narrow to wide, not as production markup.

Choose one signature element that carries the product's emphasis, and say
what it must not compete with. Record contrast pairs that need a check;
do not claim a contrast pass without a measured ratio in evidence. Record
hierarchy: what is seen first, and why that matches the brief.

When the brief asks to explore, name two directions and the constraint that
would pick one. Leave Gate B pending for the human. Do not write product
code, and do not treat a plugin invocation as a substitute for this record
when this default is the selected implementation.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
