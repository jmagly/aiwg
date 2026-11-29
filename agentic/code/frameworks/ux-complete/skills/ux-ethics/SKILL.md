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

Source: Intent `evaluate` and `specify` 1.7.4 (CC0 1.0; courtesy credit
Ghaida Zahran). See `$AIWG_ROOT/agentic/code/frameworks/ux-complete/NOTICE`.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own ethics review independently of packaging; handoff links findings without running a duplicate specification.

## Depth

- **quick**: inspect the screen's defaults, consent, exit, and any pressure in the copy or layout.
- **standard**: the flow, including cancellation, price disclosure, and reversibility.
- **full**: the standard review plus exclusion and vulnerable-person impact. A pattern the design cannot justify from the person's side blocks handoff until a human decides.

## Method

Inspect what the interface does if the person accepts every default. Record
consent as opt-in or opt-out, whether decline is as easy as accept, and
whether the decline path uses shame or a trick question. Check cancellation,
the price or commitment before the commit, and whether an action can be undone.

Look for these patterns and describe the concrete element, not a slogan:
fabricated urgency or scarcity; asymmetric effort; prechecked consent;
obstructed exits; attention capture that hides a cost; low contrast or
tiny type on unfavorable terms; mechanics that punish absence; exclusion
by language, locale, connectivity, or ability. If the audience may include
children or people under financial pressure, say how the pattern lands on
them and leave heightened-risk research as a gap.

For each finding record the harm, the severity (critical, high, or residual),
a mitigation the owning skill can make, the owner (`ux.copy`, `ux.flows-ia`,
`ux.visual-direction`, or the human), and the risk that remains if the
mitigation ships. A pattern with no user-side justification is critical and
blocks packaging until the human accepts the residual risk in writing.
This review is not human acceptance, and it does not clear the design.
Critique may notice a symptom; it does not replace this record.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
