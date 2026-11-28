---
name: ux-metrics
namespace: aiwg
platforms: [all]
description: Outcome metrics with definitions, baseline availability, target, measurement method, owner and guardrails.
triggers:
  - ux.metrics
  - ux metrics
---

# UX success metrics

AIWG default for `ux.metrics`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.metrics.yaml`.
This is original AIWG guidance; optional method providers are call-only.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own measurement design; framing states the goal and research owns observed findings.

## Work

1. Translate the brief outcome into measurable task success, time/error or satisfaction indicators.
2. Define each numerator/denominator, segment, collection method, baseline status, target and owner.
3. Include privacy and regression guardrails; propose a measurement plan where data is absent, never fabricate results.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
