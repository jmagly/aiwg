---
name: ux-ethics
namespace: aiwg
platforms: [all]
description: Consent, reversibility, privacy, exclusion and coercion findings with mitigations, owners and residual risks.
triggers:
  - ux.ethics
  - ux ethics
---

# Ethics and dark-pattern review

AIWG default for `ux.ethics`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.ethics.yaml`.
This is original AIWG guidance; optional method providers are call-only.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own ethics review independently of packaging; handoff links findings without running a duplicate specification.

## Work

1. Inspect defaults, consent, cancellation, pricing disclosure, reversibility and data minimization.
2. Identify manipulative language, obstructed exits, exclusion risks and vulnerable-user impacts.
3. Return concrete harms, severity, mitigations, owners and residual risks; do not treat a checklist as human acceptance.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
