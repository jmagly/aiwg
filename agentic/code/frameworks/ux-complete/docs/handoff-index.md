# UX stage records and handoff completeness

UX Complete ships nine discoverable templates and the `ux-handoff-index` skill.
Use `aiwg discover "UX studio stage" --type template` and
`aiwg show template ux-00-brief-template --body` to inspect them. The full map
is `$AIWG_ROOT/agentic/code/frameworks/ux-complete/skills/flow-ux-studio/references/stage-templates.md`.

Resolve `aiwg artifacts path --json --check-write` in the owning project first.
Stage files 00-brief.md through 07-handoff.md and index.md belong under
`<artifact_root>/ux/<slug>/`. Manifest `memory.creates` declares the logical
UX output path; the existing resolver honors external artifact roots and
environment overrides. An unavailable external root is an error, without a
repository-local fallback. Product code stays in the owning repository.

After completing the records and human Gates A/B/C, run:

```bash
node "$AIWG_ROOT/tools/ux/handoff-index.mjs" settings-redesign /path/to/project
```

The runner reads Tier and Review-only from the brief. Quick requires
00,03,04,05,06,07; standard/full requires 00–07; review-only drops 05. Required
records must be nonempty with Status: Complete and Gaps: none. Each gate's
exact second-level heading contains Decision: approved, the human Answer, By
and a valid ISO calendar Date. `06-verify.md` must have exactly one
Blocking: none and Evidence gaps: none. Duplicate fields, examples, placeholders,
unknown tiers, pending gates, findings and missing evidence cannot pass.
The Verification results section must be nonempty; its table is copied into the index.

Exit codes: 0 complete, 1 incomplete, 2 execution/routing error. Successful
execution writes index.md even when incomplete; read its Gaps and Next action.
Only completion adds a UTC activity.log entry under the same routed root.
Repeated complete checks do not duplicate the entry; a subsequent incomplete
check replaces the index while preserving historical activity.

This is a deterministic record check. It does not run a browser, attest human
identity, inspect screenshots or judge evidence quality. Live verification is
owned by #4534. Human reviewers must confirm evidence before clearing gaps.
Review-only still requires live evidence and clear blockers to complete.
