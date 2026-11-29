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

Source: Intent `investigate` 1.7.4 (CC0 1.0; courtesy credit Ghaida Zahran)
and Design `research-synthesis` plus `user-research` 1.2.0 (Apache-2.0;
Copyright Anthropic). See `$AIWG_ROOT/agentic/code/frameworks/ux-complete/NOTICE`.
Changed: condensed, connector instructions removed, and rebound to this
capability contract.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own synthesis; framing owns scope and critique evaluates designs rather than inventing research.

## Depth

- **quick**: synthesize only the notes already in `context`. If none exist, list the questions a later study would ask and stop.
- **standard**: synthesize supplied evidence and, where it is thin, a method plan (who, method, what decision it informs).
- **full**: add an interview or usability protocol and a findings structure with counts, contradictions, and open questions. Still never invent sessions.

## Method

Inventory every supplied source. Mark each item as observation or
interpretation. An observation names who and what happened. An interpretation
says what that suggests, and it stays weaker than the observation.

Choose a method only for a stated decision:

| Decision | Method | What to plan |
|---|---|---|
| Why people do this | Interview | 5–8 sessions; opening, context, deep dive, close |
| Whether a flow works | Usability tasks | Task in the user's words; success is outcome, not clicks |
| How many people hold a view | Survey | Screener, one idea per question, sensitive items last |
| Whether labels match mental models | Card sort or tree test | Items from the IA, not from a visual design |

When writing a guide, probe what happened last time, not what the person
would hypothetically do. Do not lead with the proposed solution. Plan consent:
purpose, data use, right to stop, anonymized quotes. Do not include minors
or other heightened-risk groups without a human decision recorded as a gap.

Synthesize by grouping observations, then naming a theme only if you can say
it in one or two sentences and point at the sources. Keep contradictory
evidence in the theme. Write each finding as a count plus a citation, for
example "4 of 6 supplied notes describe a workaround", or state that the
count is unknown. Separate a segment only when the notes show a different
need, not a demographic label alone.

Recommendations point at a finding. Questions still unanswered stay in
`gaps`. Never invent interviews, quotes, or participant counts.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
