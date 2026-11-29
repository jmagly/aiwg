---
name: ux-02-structure-template
description: UX studio stage 2 structure and flows record with inputs, owners, evidence and gaps.
---

# Structure and flows

Status: Pending
Gaps: pending

## Inputs

Record brief/spec revision, supplied evidence and applicable constraints.

## Capability owners

Route ux.flows-ia, ux.edge-states. Record one callable owner per concern and availability.

## Journeys and navigation

Describe entry points, tasks, exits, information architecture and service boundaries.

## Screen and state inventory

| Screen | Default | Loading | Empty | Error | Recovery | Owner |
|---|---|---|---|---|---|---|
| pending | pending | pending | pending | pending | pending | pending |

Full tier routes the complete edge-state inventory to ux.edge-states.

## Result

Record the actual outcome and any tier/mode omissions with reasons.

## Evidence

Link inspected evidence and identify revision, check owner and date.

## Open gaps

Record gaps and return stage, or none after resolution. Set Status: Complete and
Gaps: none only after the record and its evidence are complete. Gate sections use
Decision: approved plus the human's Answer, By and Date (YYYY-MM-DD); never infer
approval. Resolve the artifact root with aiwg artifacts path --json --check-write
and save as ux/<slug>/02-structure.md beneath artifact_root.
