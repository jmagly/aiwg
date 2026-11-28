---
name: ux-problem-framing
namespace: aiwg
platforms: [all]
description: Goal, audience, user problem, constraints, non-goals and measurable success; separate assumptions from evidence.
triggers:
  - ux.problem-framing
  - ux problem framing
---

# Problem framing

AIWG default for `ux.problem-framing`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.problem-framing.yaml`.
This is original AIWG guidance; optional method providers are call-only.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own the problem statement; research owns evidence synthesis and metrics owns measurement design.

## Work

1. Confirm who needs what outcome and why the current experience fails.
2. List constraints, non-goals, evidence links and assumptions with questions to resolve.
3. Propose the smallest scope and a success measure; return Gate A to the human.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
