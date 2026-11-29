---
name: ux-critique
namespace: aiwg
platforms: [all]
description: Evidence-linked findings by severity, rationale, repair proposals and remaining uncertainty.
triggers:
  - ux.critique
  - ux critique
---

# Design critique

AIWG default for `ux.critique`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.critique.yaml`.

Source: Intent `evaluate` 1.7.4 (CC0 1.0; courtesy credit Ghaida Zahran)
and Design `design-critique` 1.2.0 (Apache-2.0; Copyright Anthropic).
See `$AIWG_ROOT/agentic/code/frameworks/ux-complete/NOTICE`.
Changed: critique dimensions and heuristic method condensed; connector steps removed.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own design evaluation; copy owns edits and accessibility owners supply their distinct evidence.

## Depth

- **quick**: first impression, whether the primary task is possible, hierarchy, consistency with the system, and one accessibility glance. Match the stage: early work gets direction, late work gets defects.
- **standard**: the quick pass plus heuristic verdicts for the flow.
- **full**: add a cognitive walkthrough of the primary task and an explicit list of what was not reviewed.

## Method

Name what was reviewed, who it is for, and the stage. Be specific: the
element, the task, the effect. Say what works as well as what fails. Suggest
a repair. Do not grade a missing spec as if you had seen it.

On every tier, answer: what draws the eye first, and is that the task; can
the person finish; are actions recognizable; is the reading order clear; do
spacing, type, and components follow the system.

For standard and full, judge Nielsen's ten heuristics as holds, strained, or
broken. Broken means the person is blocked or misled. Strained means they
can recover. Holds means no finding beyond polish. Cover status, language,
exits, consistency, error prevention, recognition, shortcuts, focus, error
recovery, and help.

For a full walkthrough, take the primary task one step at a time: will they
form the right goal, see the action, connect it with the result, and notice
progress afterward. A failed step names the screen.

Severity is critical (task blocked or harm), major (significant friction),
minor (recoverable), or cosmetic. Suspected deceptive patterns route to
`ux.ethics`; this skill does not clear them. Static observations are not
live evidence. Copy edits go to `ux.copy`. Implementation defects found in
a built UI still need the check that observed them.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
