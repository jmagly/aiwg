---
name: ux-critique
namespace: aiwg
platforms: [all]
description: Evidence-linked findings by severity, rationale, repair proposals and remaining uncertainty.
triggers:
  - ux.critique
  - ux critique
---

# UX critique

AIWG default for `ux.critique`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.critique.yaml`.
This is original AIWG guidance; optional method providers are call-only.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own design evaluation; copy owns edits and accessibility owners supply their distinct evidence.

## Work

1. Compare the design with brief, tasks, constraints and existing evidence.
2. Inspect hierarchy, consistency, discoverability, feedback, recovery and responsive risks.
3. Return severity-ranked findings with screen references, impact and concrete repairs; distinguish static observations from live evidence.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
