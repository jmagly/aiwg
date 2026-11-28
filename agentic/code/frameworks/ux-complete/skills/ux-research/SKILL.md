---
name: ux-research
namespace: aiwg
platforms: [all]
description: Source-linked findings, confidence, contradictions, unanswered questions and a research plan where supplied evidence is insufficient.
triggers:
  - ux.research
  - ux research
---

# Research synthesis

AIWG default for `ux.research`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.research.yaml`.
This is original AIWG guidance; optional method providers are call-only.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own synthesis; framing owns scope and critique evaluates designs rather than inventing research.

## Work

1. Inventory supplied notes and sources; distinguish participant observations from interpretations.
2. Group findings, cite source references and retain contradictory evidence and confidence.
3. When research is absent, produce questions and a recruitment/method plan; never invent interviews.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
