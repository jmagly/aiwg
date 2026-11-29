---
name: ux-flows-ia
namespace: aiwg
platforms: [all]
description: Entry and exit points, journeys, navigation hierarchy, screen inventory and alternate paths.
triggers:
  - ux.flows-ia
  - ux flows ia
---

# Flows and information architecture

AIWG default for `ux.flows-ia`. Load the contract from
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/capabilities/ux.flows-ia.yaml`.

Source: Intent `journey` and `organize` 1.7.4 (CC0 1.0; courtesy credit
Ghaida Zahran). See `$AIWG_ROOT/agentic/code/frameworks/ux-complete/NOTICE`.

## Inputs and ownership

Require `brief`, `tier` (quick, standard or full), supplied `context` and
`artifact_path`. Use the smallest adequate depth. Missing evidence is a gap,
never permission to invent research, execution or human approval.

Own navigation and journeys; edge-states owns detailed exceptional states.

## Depth

- **quick**: one path from entry to the requested outcome, with back and cancel. Skip a new taxonomy.
- **standard**: the primary journey plus the navigation that makes the start findable, with labels and one recovery path.
- **full**: context and device variants, save/resume, channel handoffs, taxonomy notes, and an IA test plan. Do not invent test results.

## Method

Map the journey from the person's goal, not from the screen list. For each
step record entry, the decision, the action, the feedback, and where they
can abandon or go back. Prefer fewer branches. Prevent errors before
designing recovery, and point exceptional states at `ux.edge-states` instead
of specifying them here.

Note variants only when behavior changes: narrow versus wide layout, a
returning person versus a first visit, and a channel change (for example
mail into the product). For save/resume, say what persists, what expires,
and what the returning person sees. If research showed distinct goals that
do not converge, keep separate journeys. Do not smooth them into one arc.

Choose a navigation pattern that matches the content, and say why the others
were set aside: hierarchy, hub, flat set, facets, dashboard, or a sequence.
Labels name the destination in the audience's words. A label that only names
a category ("Resources") is a gap until it says what is inside.

Check wayfinding on the primary path: where am I, where can I go, am I
still on the path, and does the arrival match the label? Search serves
known-item seeking; browse serves exploration. A zero-results moment needs
a recovery route, specified later by edge-states and copy.

Where labels are untested, add a card-sort or tree-test plan as a gap with
the decisions it would settle. Screen structure belongs to `ux.wireframes`.
Copy wording belongs to `ux.copy`.

## Result

Before writing, run `aiwg artifacts path --json --check-write` and require
`artifact_path` beneath its `artifact_root`. Product code belongs in the
owning repository; stage records belong in `ux/<slug>/` beneath that root.
Write the concern result, source references, decisions and open gaps into
the requested record, preserving other concerns if a stage record is shared.
Return `summary`, `artifact_path`, `evidence` (source/check references) and
`gaps` (unresolved questions or missing checks). Do not claim a gate passed,
a worker ran or a live check succeeded without the corresponding evidence.
