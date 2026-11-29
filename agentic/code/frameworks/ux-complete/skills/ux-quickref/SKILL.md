---
name: ux-quickref
namespace: aiwg
platforms: [all]
kernel: true
description: AUTO-INVOKE for UX design, screen redesign, UX review or design handoff. UX Complete routes quick, standard and full studio work through stages 0–7 and human gates.
triggers:
  - ux-quickref
  - design this screen
  - ux review of
  - prepare a design handoff
  - design and build this ui
  - redesign this page
---

# UX Complete Quick Reference

Discover the process, inspect the metadata card, then load its body and rules:

```bash
aiwg discover "design this screen"
aiwg discover "ux review of"
aiwg discover "prepare a design handoff"
aiwg show skill flow-ux-studio --body --rules --with-rule-bodies
aiwg show agent ux-studio-orchestrator --body
```

If discovery is unavailable, use the canonical source under
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/`.

| Tier | Use | Required stages |
|---|---|---|
| quick | One screen, copy change or existing-page review | 0, 3, 4, 5, 6, 7 |
| standard | New multi-screen flow or feature | 0–7 |
| full | Product area, IA change or high-risk UX | 0–7 at full depth |

Review-only skips build (5). Explore mode builds and verifies each direction
before Gate B, then finalizes screens and handoff for the chosen direction.
Gate A confirms scope, Gate B chooses direction, Gate C signs off. Use the
available native question tool, or one formatted text question with options;
wait for a human answer. No response is a pending gate.

The flow routes concerns by IDs such as `ux.copy`, `ux.critique`,
`ux.a11y-design` and `ux.handoff`. Read its `references/tool-map.md` for all
concerns and ownership. Capability contracts and defaults ship in #4532; load
`ux-<concern>` with `aiwg show skill` for an offline AIWG implementation.
The flow's `references/provider-resolution.md` selects callable optional skills
and records which implementation ran, falling back to AIWG when unavailable.
Stage templates and `ux-handoff-index` ship in #4533; live verify ships in #4534.
Until a required capability
resolves, return a pending routing plan and record the gap. This package
ships process instructions, not evidence of an executed UX run.

Before writing, resolve `aiwg artifacts path --json --check-write` and use
`<artifact_root>/ux/<slug>/`. Keep product code in the target repository.
Overview: `$AIWG_ROOT/docs/frameworks/ux-complete/overview.md`.

Discover `aiwg discover "UX studio stage" --type template` for 00–07 and index
records. Load `aiwg show skill ux-handoff-index --body` after Gate C. Its
checker writes index.md and refuses completion with missing files, pending or
undated human gates, blockers or verification evidence gaps.

Live verification (#4534): discover `ux-live-verify` for `ux.a11y-live`, then
load `browser-driver` and `browser-control-safety` from browser-control. Inspect
375/768/1280 screenshots and keyboard, axe, console and reduced-motion evidence.
No driver or missing evidence leaves stage 6 incomplete; preserve its aggregate
`Blocking:` line for `ux-handoff-index`. Headless fallback requires an installed
project Playwright/browser; axe prefers project dependencies with optional
pinned CDN loading. Guide: `$AIWG_ROOT/docs/frameworks/ux-complete/live-verification.md`.
