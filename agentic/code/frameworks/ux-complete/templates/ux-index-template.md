---
name: ux-index-template
description: UX handoff completeness index linking brief, gate decisions, stage artifacts, verification and gaps.
---

# Run title

Status: Incomplete
Tier: pending
Review-only: pending
Date: pending

## What this is

Link 00-brief.md and summarize goal, audience and scope.

## Decisions

Copy Gate A/B/C human answers, names and dates from 00, 03 and 07.

## Artifacts

In the generated `index.md`, write each stage file below as a relative Markdown link to that file in the run folder.

| Stage | File | Owner tool | Requirement |
|---|---|---|---|
| 00 | Brief (`00-brief.md`) | pending | pending |
| 01 | Research (`01-research.md`) | pending | pending |
| 02 | Structure (`02-structure.md`) | pending | pending |
| 03 | Direction (`03-direction.md`) | pending | pending |
| 04 | Screens (`04-screens.md`) | pending | pending |
| 05 | Build (`05-build.md`) | pending | pending |
| 06 | Verify (`06-verify.md`) | pending | pending |
| 07 | Handoff (`07-handoff.md`) | pending | pending |

## Verification

Copy the 06-verify.md result table, Blocking line and Evidence gaps line.

## Gaps

List missing/empty records, pending status, gates, blockers or missing evidence.
Only ux-handoff-index's passing checks permit Status: Complete; never complete
with gaps. Resolve aiwg artifacts path --json --check-write and write index.md
under ux/<slug>/ beneath artifact_root. Quick requires 00,03,04,05,06,07;
standard/full requires 00–07; review-only drops 05.

## Next action

Return to named stages and rerun ux-handoff-index after repairs and human answers.
