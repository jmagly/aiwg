---
name: ux-metrics
namespace: aiwg
platforms: [all]
description: Outcome metrics with definitions, baseline availability, target, measurement method, owner and guardrails.
triggers:
  - ux.metrics
  - ux metrics
---

# Success metrics

AIWG default for `ux.metrics`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.metrics.yaml`.

Source: Intent `measure` 1.7.4 (CC0 1.0; courtesy credit Ghaida Zahran).
See `$AIWG_ROOT/agentic/code/frameworks/ux-complete/NOTICE`.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own measurement design; framing states the goal and research owns observed findings.

## Depth

- **quick**: one success measure tied to the brief's outcome, plus one counter-metric.
- **standard**: a goal, signal, and metric chain for the primary task, with definition, baseline status, target, and owner.
- **full**: add the funnel steps, a guardrail, and how qualitative evidence would confirm or challenge the number. An experiment plan names the hypothesis and what is still unknown. Do not compute a sample size you did not calculate from supplied inputs.

## Method

Pick two or three HEART dimensions that match the intent. Task success and
satisfaction matter for a completion flow; adoption and retention matter when
the brief is about coming back. Engagement is not a substitute for value.
For every optimized metric, name a counter-metric that would show harm.

Write a chain: the goal in the person's outcome, the observable signal, and
the metric as a numerator, a denominator, a segment, a source, a frequency,
and a threshold. "Improve the experience" is not a goal. If the baseline is
unknown, say so. If no collection method exists, propose a plan and put the
missing instrument in `gaps`. Never fabricate a rate, a count, or a test result.

On a full pass, list funnel steps as observable events and the drop you would
investigate first. Guardrails include privacy (what is not collected, and
retention) and a regression the change must not worsen. When a metric
contradicts a framing assumption, name the assumption and the evidence, and
return the decision to the human. Measurement does not reopen the brief by
itself. A single metric moving the desired way is not proof the person is
better off.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
