---
name: ux-handoff
namespace: aiwg
platforms: [all]
description: Screen or flow specifications linking approved decisions, states, copy, implementation, checks, owners and open risks.
triggers:
  - ux.handoff
  - ux handoff
---

# Design handoff

AIWG default for `ux.handoff`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.handoff.yaml`.
This is original AIWG guidance; optional method providers are call-only.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Package approved work; ethics owns its review, index/completeness belongs to ux-handoff-index (#4533).

## Work

1. Package screen specs for quick or whole-flow specs for standard/full, with links to source records.
2. Include tokens, structure, copy, states, interactions, implementation references and actual verification findings.
3. List unresolved risks and owners, pending gates and delivery gaps. Leave Gate C to the human and completeness to ux-handoff-index.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
