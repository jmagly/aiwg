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

Source: Intent `strategize` 1.7.4 (CC0 1.0; courtesy credit Ghaida Zahran,
https://github.com/ghaida/intent). See `$AIWG_ROOT/agentic/code/frameworks/ux-complete/NOTICE`.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own the problem statement; research owns evidence synthesis and metrics owns measurement design.

## Depth

- **quick**: one screen or a copy change. Answer who, what failed, the constraint that binds, and the smallest change. One success signal for metrics to formalize.
- **standard**: a multi-screen flow. Situation, complication, and proposed resolution, plus the five questions below with an explicit gap where evidence is missing.
- **full**: a product area or IA change. Add non-goals, competing alternatives already in market or in the product, and the assumption that would reopen the brief.

## Method

State the brief as situation, complication, resolution. The situation is the
specific present state, not a category label. The complication is the tension
the supplied evidence supports. Refuse a complication written to fit a
prechosen solution. The resolution is the smallest change that addresses that
tension, and why this is the moment.

Answer these questions. Each unanswered question is a gap, not a guess:

1. Problem: who is blocked, and what do they do today instead?
2. Audience: which people are in scope, and which are explicitly out?
3. Solution fit: why this change, rather than a policy, content, or support change?
4. Feature fit: what is in the first slice, and what is a non-goal?
5. Landscape: what already exists in the product or in supplied comparisons?

Separate evidence links from assumptions. An assumption names the question
that would retire it and who can answer. Hand measurement design to
`ux.metrics` and evidence synthesis to `ux.research`. Return Gate A to the
human. Do not mark the gate passed.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
