# UX stage template map

Discover with `aiwg discover "UX studio stage" --type template`; inspect with
`aiwg show template <id> --body`. Resolve `aiwg artifacts path --json --check-write`
before writing. Every filename is relative to `<artifact_root>/ux/<slug>/`.

| Stage | Template ID | Output |
|---|---|---|
| 0 | ux-00-brief-template | 00-brief.md |
| 1 | ux-01-research-template | 01-research.md |
| 2 | ux-02-structure-template | 02-structure.md |
| 3 | ux-03-direction-template | 03-direction.md |
| 4 | ux-04-screens-template | 04-screens.md |
| 5 | ux-05-build-template | 05-build.md |
| 6 | ux-06-verify-template | 06-verify.md |
| 7 | ux-07-handoff-template | 07-handoff.md |
| Index | ux-index-template | index.md |

Quick omits 1/2; review-only omits 5. Preserve required sections, record tier/mode
omissions with reasons, and replace pending content with actual outcomes. Common
sections cover Inputs, Capability owners, Result, Evidence and Open gaps.
Status and Gaps are explicit fields consumed by `ux-handoff-index`; do not mark
them complete/none until evidence is reviewed. Gate sections preserve the human
answer, name and date. Verification preserves Blocking and Evidence gaps lines.

Use `ux-handoff-index` after Gate C to regenerate the index. It reports missing
records and invalid metadata as incomplete, even when an earlier index passed.
