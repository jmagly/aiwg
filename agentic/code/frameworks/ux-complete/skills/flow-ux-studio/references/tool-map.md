# UX capability map

Stable concern IDs for routing. Contracts in `capabilities/` and defaults named
`ux-<concern>` ship with #4532; `ux.a11y-live` is owned by #4534. Use
[provider resolution](provider-resolution.md) and `provider-implementations.json`
for callable provider preference, tier order and actual invocation reporting.
If unresolved, record unavailable and return a pending plan.

| Source concern | Capability ID | Quick | Standard/full |
|---|---|---|---|
| Problem framing | `ux.problem-framing` | Bounded brief | Strategy and framing |
| Research | `ux.research` | Not required | Synthesis/research plan |
| Flows and IA | `ux.flows-ia` | Not required | Journeys and navigation |
| Edge states | `ux.edge-states` | Screen checklist | Full: state inventory |
| Visual direction | `ux.visual-direction` | Token/layout plan | Token/layout plan |
| Design-system fit | `ux.design-system` | Audit existing tokens | Audit existing tokens |
| Copy | `ux.copy` | Per-screen copy | Flow-wide voice and variants |
| Wireframes | `ux.wireframes` | Not required | Screen structure |
| Build | `ux.build` | Implement/review | Implement/review |
| Accessibility (design) | `ux.a11y-design` | Proportionate checklist | Design-time review |
| Accessibility (live) | `ux.a11y-live` | Live evidence | Live evidence |
| Critique | `ux.critique` | Focused review | Heuristics and flow review |
| Metrics | `ux.metrics` | Brief success measure | Full: success metrics |
| Handoff | `ux.handoff` | Screen specification | Whole-flow package |
| Ethics / dark patterns | `ux.ethics` | Record concerns | Explicit pre-handoff review |

## One owner per concern

- Choose one callable implementation per ID and record the choice. Optional
  provider absence falls back to a discovered AIWG default, when available;
  if no implementation exists, return the gap. Never read caches.
- Copy has one owner per screen; do not run two providers over the same copy.
- Visual direction creates tokens; design-system review audits/constrains them.
- Accessibility design and live verification are distinct moments. An extra
  checklist is a fallback for a missing design review, never a live-test pass.
- Handoff packages the whole run and may attach per-screen specifications.
  Completeness/index uses `ux-handoff-index`; stage templates are listed in
  [the template map](stage-templates.md). Live evidence via browser-control is #4534.
- SDLC UX agents stay in sdlc-complete. When the install registry lists `sdlc`
  or `sdlc-complete`, use `ux-lead`, `product-designer`, `accessibility-specialist`,
  `frontend-specialist` and `react-expert` as reviewers and fallbacks
  (`aiwg show agent`). When those keys are absent, do not load their files.
  This package does not duplicate them or claim they are installed.
- Adapted Intent and Design methods ship in the default skills (#4536).
  Read `NOTICE` for credit, the Apache-2.0 text, and the change note.
  frontend-design content is call-only through a registered provider and is
  never copied. No provider-specific tool names are needed to run this flow.

## Builders and unavailable delegation

All builders receive the same written direction/spec and pass/fail checks.
Resolve workers through `aiwg models resolve`; use the rendered command or MCP
descriptor exactly. Do not construct vendor CLI flags from memory. Check resolved
capacity and independently rerun worker checks. If the current host cannot spawn,
return a plan with stage, ID, implementation/availability, inputs, expected
artifact, checks and gate for the parent to dispatch; do not invent execution.

## Live verification implementation (#4534)

`ux-live-verify` implements `ux.a11y-live` through the existing browser-control
`browser-driver` and its safety rule. Inspect every screenshot at 375/768/1280;
collect keyboard, axe WCAG 2.2 AA, console and reduced-motion evidence. Missing
driver/inspection/scan evidence stays incomplete. The stage 6 `Blocking:` line
aggregates critical/serious axe findings, traps, unreachable controls, layout
breaks and required evidence gaps for `ux-handoff-index`. See
`$AIWG_ROOT/docs/frameworks/ux-complete/live-verification.md` for the project axe,
optional pinned CDN and CSP accessibility-tree strategy.
