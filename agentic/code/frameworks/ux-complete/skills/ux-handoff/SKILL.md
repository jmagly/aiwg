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

Source: Intent `specify` 1.7.4 (CC0 1.0; courtesy credit Ghaida Zahran)
and Design `design-handoff` 1.2.0 (Apache-2.0; Copyright Anthropic).
See `$AIWG_ROOT/agentic/code/frameworks/ux-complete/NOTICE`.
Changed: spec sections condensed; readiness and the entry record kept;
design-tool export and tracker steps removed.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Package approved work; ethics owns its review, index/completeness belongs to ux-handoff-index (#4533).

## Depth

- **quick**: one screen specification from the records that exist.
- **standard**: a flow package and an entry record that says how the pieces fit.
- **full**: the standard package plus a readiness check. Missing readiness items are gaps, not silent omissions.

## Method

Do not invent a measurement, a token, or a behavior that no earlier record
states. An unspecified value is a gap.

A screen spec includes: what the screen is for; layout regions and how they
change by width; token names used (values only when the direction recorded
them); components and variants; interaction states; content limits and
truncation; empty, loading, and error references; and accessibility notes
already decided (focus order, names, keyboard). Motion is included only when
a record specified duration and easing.

For standard and full, write one entry record:

- What it is: the product, the change, and who it is for, from the brief.
- Contents: each source record path and one line on what it holds.
- How the pieces fit: one row per screen linking journey step, structure, states, and copy.
- Left to the builder: technology and anything the design deliberately left open.
- Open questions: plain questions that affect the build, each pointing at a record.

Readiness for a full package requires an approved brief, screens for the
journey, no open critical critique, and a linked ethics review. If one is
missing, name it and the skill that should settle it. Do not claim the
package is ready. Leave Gate C to the human. Do not claim the completeness
index passed.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
