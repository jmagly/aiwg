# UX Complete

An opt-in, provider-neutral UX lifecycle: brief → research → structure →
direction → screens and copy → build → verify → handoff. Human Gates A/B/C
hold scope, direction and sign-off. Choose quick, standard or full depth;
explore mode compares verified prototypes before the direction decision.

```bash
aiwg use ux-complete
# Alias: aiwg use ux
aiwg discover "design this screen"
aiwg show skill flow-ux-studio --body
```

Use the existing `--provider <provider>` option to select your AI tool.
The kernel `ux-quickref` is the entry point; the standard flow is fetched
through discovery and show. No plugin is required to deploy this package.

## Available in wave 1 (#4531)

- `ux-quickref`: discovery phrases and lifecycle orientation.
- `flow-ux-studio`: stages 0–7, tiers, explore mode and human gates.
- `ux-studio-orchestrator`: tier-alias agent routing by capability ID;
  returns a routing plan if delegation is unavailable.
- `flow-ux-studio/references/tool-map.md`: one owner per UX concern.

## Capability contracts (#4532)

Fourteen `OpsCapability` contracts and `ux-<concern>` default skills cover the
design/build concerns without external plugins. The manifest points to
`provider-implementations.json`; `scripts/capabilities.mjs` selects a callable
Intent, Design or frontend-design skill when present, otherwise AIWG. Its
host-hook result records the actual implementation and unavailable attempts.
See `skills/flow-ux-studio/references/provider-resolution.md` for inputs,
outputs, tier preferences and overlap rules. No provider caches are read.
`ux.a11y-live` ships as `ux-live-verify` (#4534); no static checklist proves
live success. A complete run also needs human gates and the #4533 handoff index.
If a required capability cannot resolve, record it as unavailable and return a
pending routing plan. Do not claim a verified design or complete handoff from
this scaffold alone.

## Follow-up slices

| Issue | Ownership |
|---|---|
| #4532 | Shipped: capability contracts, AIWG defaults and optional provider mappings. |
| #4533 | Shipped: stage templates and deterministic handoff completeness index. |
| #4534 | Shipped: `ux-live-verify` on browser-control, project axe/CDN/CSP strategy and stage 6 blockers. |
| #4535 | Shipped: complementary sdlc-complete touchpoints without duplicate UX agents. |
| #4536 | Shipped: Intent and Design methods adapted into the default skills. Attribution is in `NOTICE`. |
| #4537 | Prompt-led user guide: `$AIWG_ROOT/docs/frameworks/ux-complete/user-guide.md`. |

Stage records resolve beneath the artifact root returned by
`aiwg artifacts path --json --check-write`, in `ux/<slug>/`.
Product code belongs in its owning repository. Existing SDLC specialists
remain owned by sdlc-complete; this framework adds only its orchestrator.
When the install registry lists `sdlc` or `sdlc-complete`, `ux-lead`,
`product-designer`, `accessibility-specialist`, `frontend-specialist` and
`react-expert` are reviewers and fallbacks. When those keys are absent, the studio flow stands alone and does not load those agent files.

Nine stage/index templates are discoverable with
`aiwg discover "UX studio stage" --type template`. After Gate C load
`ux-handoff-index` to check required records, human answers/dates and verification
gaps. Its runner writes a routed index and only records completion on a pass.

The lifecycle is adapted from an earlier internal ux-studio process. Optional providers
are selected through capability discovery, never by reading installed caches.
Where a default was only a stub, the skill now carries a condensed Intent
(CC0 1.0) or Design (Apache-2.0) method, rewritten in AIWG's voice. Credit,
the Apache-2.0 license text, and the change note are in `NOTICE` beside this
file. frontend-design content is call-only when that skill is callable; it is
never copied or adapted. `ux-visual-direction` and `ux-build` stay original
AIWG guidance for that reason.
See `$AIWG_ROOT/docs/frameworks/ux-complete/overview.md` for deployment boundaries.

`ux-live-verify` now implements the live `ux.a11y-live` concern. It requires a
callable browser-control driver and inspected evidence; missing drivers or scan
coverage leave handoff incomplete. See
`$AIWG_ROOT/docs/frameworks/ux-complete/live-verification.md` for setup boundaries,
headless fallback, offline tests and the aggregate stage 6 `Blocking:` contract.
