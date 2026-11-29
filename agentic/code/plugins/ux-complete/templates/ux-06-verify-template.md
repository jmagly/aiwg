---
name: ux-06-verify-template
description: UX studio stage 6 verification record with inputs, owners, evidence and gaps.
---

# Verification

Status: Pending
Gaps: pending

## Inputs

Record brief/spec revision, supplied evidence and applicable constraints.

## Capability owners

Route ux.a11y-live, ux.critique, ux.a11y-design, ux.metrics. Record one callable owner per concern and availability.

Blocking: pending from ux-live-verify
Evidence gaps: pending

## Verification results

| Check | Result | Inspected evidence | Owner / date |
|---|---|---|---|
| Console | pending | pending | pending |
| Layout 375 / 768 / 1280 | pending | pending | pending |
| Keyboard reachability / focus / traps | pending | pending | pending |
| WCAG 2.2 AA scan | pending | pending | pending |
| Reduced motion | pending | pending | pending |
| Critique | pending | pending | pending |

Open and inspect screenshots. Static critique cannot substitute for live evidence.
Standard/full checks design accessibility decisions; full defines success metrics.
Explore verifies every direction, naming the revision and evidence for each.

## Findings and repair rounds

Critical/serious a11y violations, traps, unreachable controls and broken layouts
block handoff. Record repairs and reruns; stop after two failed repair rounds.
Review-only records findings without changing product code. Missing live access
leaves Evidence gaps pending. Only verified absence permits Blocking: none.

## SDLC test evidence

When the install registry lists `sdlc` or `sdlc-complete` and Blocking is none,
attach these results as test evidence. Pending or blocked results are gaps.
When those keys are absent, keep the results in this record only.

## Result

Record the actual outcome and any tier/mode omissions with reasons.

## Evidence

Link inspected evidence and identify revision, check owner and date.

## Open gaps

Record gaps and return stage, or none after resolution. Set Status: Complete and
Gaps: none only after the record and its evidence are complete. Gate sections use
Decision: approved plus the human's Answer, By and Date (YYYY-MM-DD); never infer
approval. Resolve the artifact root with aiwg artifacts path --json --check-write
and save as ux/<slug>/06-verify.md beneath artifact_root.
