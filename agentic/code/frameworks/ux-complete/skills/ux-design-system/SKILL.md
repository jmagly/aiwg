---
name: ux-design-system
namespace: aiwg
platforms: [all]
description: Inventory of supplied tokens/components, reuse decisions, inconsistencies and constraints for the visual plan.
triggers:
  - ux.design-system
  - ux design system
---

# Design-system fit

AIWG default for `ux.design-system`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.design-system.yaml`.

Source: Design `design-system` 1.2.0 (Apache-2.0; Copyright Anthropic).
See `$AIWG_ROOT/agentic/code/frameworks/ux-complete/NOTICE`.
Changed: audit, document, and extend modes rewritten for this contract;
connector and code-sample templates removed.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Audit and constrain existing tokens; visual-direction proposes additions and build implements them.

## Depth

- **quick**: compare the requested screen with supplied primitives. List reuse, gaps, and inconsistencies. Do not design a new component.
- **standard**: the audit plus documentation of any component the flow must use and that lacks a usage note.
- **full**: add an extension proposal only when no existing primitive can carry the job, with the reason each neighbor fails.

## Method

Inventory the supplied tokens and components. Tokens include color roles,
type, spacing, radius, elevation, and motion. Components include variants,
sizes, and states (default, hover, active, disabled, loading, error). An
absent inventory is a gap; do not invent a system.

Audit for names that mean the same thing, hardcoded values where a token
exists, and components missing a state the flow needs. Prefer consistency
with the system over a local improvement. Note flexibility the composition
needs, and the migration cost of any break.

Document a component as: when to use it, variants, the behavior of each
state, keyboard and name, and one misuse to avoid. Extend only after showing
the closest existing component and why it cannot carry the case. The
proposal names props, variants, states, and the tokens it must use. Open
questions stay in `gaps`.

Return constraints and exceptions for review before `ux.visual-direction`.
Do not silently replace the system.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
