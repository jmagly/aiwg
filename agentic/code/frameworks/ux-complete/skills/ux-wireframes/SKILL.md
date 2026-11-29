---
name: ux-wireframes
namespace: aiwg
platforms: [all]
description: Text wireframes for each screen with hierarchy, component placement, transitions and state variants.
triggers:
  - ux.wireframes
  - ux wireframes
---

# Wireframes

AIWG default for `ux.wireframes`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.wireframes.yaml`.

Source: Intent `wireframe` 1.7.4 (CC0 1.0; courtesy credit Ghaida Zahran).
See `$AIWG_ROOT/agentic/code/frameworks/ux-complete/NOTICE`. Visualization kits and design-tool export steps are not included.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own screen structure; flows-ia owns navigation and visual-direction owns styling.

## Depth

- **quick**: one thumbnail of the idea: the region where the decision sits, with real labels.
- **standard**: full-page text wireframes for the journey's screens, plus annotations.
- **full**: the standard set, state variants linked to `ux.edge-states`, and a short note of alternatives considered and rejected. A linked sequence is a prototype view, not a separate drawing system.

## Method

Pick the rung the decision needs. A thumbnail tests one mechanism. A full
page shows every region the real screen would have, in grayscale language:
structure, real content, and numbered notes. Do not style type, color, or
brand here.

Zone each full page: what the page is for, the primary action, secondary
actions, and the content that supports the decision. Order regions for a
narrow width first, then say what moves on a wide width. Use the copy from
`ux.copy` when it exists; otherwise use realistic placeholders and list them
as provisional.

Annotate decisions and open questions by number. Point each state variant at
the edge-state inventory instead of redrawing every failure. Reuse components
named by the design-system audit. Record a rejected alternative in one line
when exploration produced one.

Do not ship a stylesheet, icon kit, or design-tool file from this skill.
The record is the text wireframe and its annotations.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
