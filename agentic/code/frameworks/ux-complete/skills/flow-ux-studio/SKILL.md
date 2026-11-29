---
name: flow-ux-studio
namespace: aiwg
platforms: [all]
description: Run a provider-neutral UX studio flow for screen design, UX review and design handoff. Right-size quick, standard or full work through stages 0–7, explore alternatives and hold human Gates A/B/C.
triggers:
  - run the ux flow
  - ux studio
  - design this screen
  - redesign this page
  - ux review of
  - design and build this ui
  - prepare a design handoff
---

# Flow: UX Studio

One lifecycle with one owner per concern, independent of the host provider.
This skill defines process. Capability contracts and default implementations ship in
#4532; stage templates and `ux-handoff-index` ship in #4533. Live verify #4534 ships as
`ux-live-verify` on browser-control.
Do not report pending components as installed. If required work cannot
resolve, produce a pending routing plan, not a completed design run.

## Bound rules

Load with `aiwg show rule <name> --body`; stop if a required rule is unavailable.
Canonical fallbacks:

- `native-ux-tools`: `$AIWG_ROOT/agentic/code/addons/aiwg-utils/rules/native-ux-tools.md`
- `artifact-output-policy`: `$AIWG_ROOT/agentic/code/addons/aiwg-utils/rules/artifact-output-policy.md`
- `subagent-scoping`: `$AIWG_ROOT/agentic/code/addons/aiwg-utils/rules/subagent-scoping.md`

## Inputs and artifact routing

Required: a brief (goal and audience). Optional: tier, review-only, explore
direction count, screenshots, exports, descriptions, URLs, supplied research,
existing design tokens and target repository. No paid design service or design
account is assumed. Establish the owning repository before writing code.

Before any artifact write, run `aiwg artifacts path --json --check-write`.
Use `<artifact_root>/ux/<slug>/`, where slug is a short kebab-case name.
Stop if that root is unavailable. Keep product code in the owning repository;
prototype HTML, screenshots and review packages belong in the run directory.
Discover stage templates with `aiwg discover "UX studio stage" --type template`.
Use `ux-00-brief-template` through `ux-07-handoff-template` and
`ux-index-template`; see [the template map](references/stage-templates.md).

## Tiers and modes

| Tier | Use when | Required stages |
|---|---|---|
| quick | One screen, copy change, existing-page review | 0, 3, 4, 5, 6, 7 |
| standard | New multi-screen flow or feature | 0–7 |
| full | Product area, IA change, regulated or high-risk UX | 0–7 at full depth |

Choose the smallest adequate tier; record the reason. Review-only skips stage
5 at every tier. Stages 1 and 2 in quick are recorded as not required.

Explore mode applies to any tier: stage 3 records N named directions, thesis,
tradeoffs and constraints. After Gate A, build each as a disposable prototype
in stage 5 using provisional screen/copy specs, then verify every direction
in stage 6. Hold Gate B **after stage 6**, with the offline review package.
The order is 0 → (1 → 2) → 3 → provisional 4 → 5 → 6 → Gate B → final 4 → 7.
Only selected directions receive final screens/copy and handoff. If selection
changes prototype behavior or copy, rebuild and reverify before Gate C.
Review-only explore skips prototype construction: compare supplied alternatives
and evidence, record verification gaps, then ask Gate B; never imply a build ran.

## Capability preflight

Use [the capability map](references/tool-map.md). Discover each required ID,
inspect its contract and actual callable implementation, and record owner,
availability and fallback. Use the bundled AIWG default if an optional provider
is unavailable. Follow [provider resolution](references/provider-resolution.md)
to select and invoke a skill and record the implementation that actually ran;
unresolved IDs stay unavailable in the routing plan. Do not guess plugin
skill names, read installation caches or copy proprietary provider content.

## Stages

Write each stage record with inputs, capability owners, result, evidence and
open gaps before advancing. Gates remain pending until answered by the human.

### Stage 0: Brief and preflight — 00-brief.md

Record capability availability, goal, audience, constraints, success measure,
inputs, slug, target repository, tier and mode. Standard/full route problem
framing to `ux.problem-framing`; quick writes a bounded brief directly.
**Gate A (scope)** confirms tier, slug and in/out of scope before downstream work.

### Stage 1: Research — 01-research.md (standard/full)

Route `ux.research` to synthesize supplied notes or plan research when evidence
is missing. Full explores unresolved framing in greater depth. Record findings
with sources, assumptions and open questions; do not invent user research.

### Stage 2: Structure — 02-structure.md (standard/full)

Route `ux.flows-ia` for journeys, navigation and screen states. Full also uses
`ux.edge-states` for a complete state inventory and service boundaries.
Record flows, IA and per-screen states, including loading, empty and error paths.

### Stage 3: Visual direction — 03-direction.md

If a design system exists, `ux.design-system` audits it first. `ux.visual-direction`
then produces a constrained token plan: named palette values, type roles, layout
sketch and signature element. Do not write product code at this stage.
**Gate B (direction)** approves, requests adjustment or selects alternatives.
Explore mode defers this gate until every prototype has stage 6 evidence.

### Stage 4: Screens and copy — 04-screens.md

Route `ux.copy` for labels, validation, errors and empty states. Standard/full
also route `ux.wireframes`; full covers market/platform variants where needed.
Record each screen's structure, states and final copy. Route `ux.a11y-design`
before build for standard/full; quick records a proportionate design checklist.
Explore specs remain provisional until Gate B and then cover selected directions.

### Stage 5: Build — 05-build.md (skip for review-only)

Route `ux.build` with the approved direction and screen specification in the
owning repository; require component/performance review through that capability.
Record files changed and checks. Explore builds standalone fixture-data HTML
under `prototypes/`, plus `gallery.html`; prototypes do not authorize shipping.

For worker builders, write a shared bounded spec and pass/fail script. Use
`aiwg models resolve --role coding --task <class> --brief <file> --workdir <tree> --final-output <file> --transport shell --format shell`
with the configured group where applicable. Run the rendered command or MCP
descriptor exactly; respect resolved capacity and project limits. Independently
rerun checks. If spawning is unavailable, return the routing plan to the parent.

### Stage 6: Verify — 06-verify.md

Route `ux.a11y-live` (#4534, browser-control) and `ux.critique` for every tier;
standard/full also check the `ux.a11y-design` decisions. Full uses `ux.metrics`
to define measurable success. Record live console, 375/768/1280 layout screenshots
(open and inspect each), keyboard reachability/focus/traps, WCAG 2.2 AA scan
findings and reduced motion. Static critique cannot substitute for live evidence.
If live access is unavailable, record the gap and leave verification incomplete.

Load `ux-live-verify` for this live concern. Its browser-control runner supports
project-installed headless Playwright when MCP cannot connect; no driver can
produce a pass. Merge live evidence into this stage record and preserve one
aggregate `Blocking:` line, including evidence gaps, for `ux-handoff-index`.

Critical/serious accessibility violations, keyboard traps, unreachable controls
and broken layouts block handoff. Return to stage 5 for repairs; after two failed
repair rounds stop and report evidence. Review-only returns blockers as findings,
without editing product code. Explore verifies every direction before Gate B.

### Stage 7: Handoff — 07-handoff.md

Route `ux.handoff` for per-screen specs (quick) or the whole flow (standard/full).
Route `ux.ethics` for standard/full before packaging. Include unresolved risks,
owners and verified outcomes. In explore mode, and for wider-team review, prepare
`share/` before the relevant gate: offline index, screenshots/phone previews,
feedback helper, annotated per-direction explainers and README. Check the offline
package locally before delivery; record unavailable export tooling as a gap.

**Gate C (sign-off)** accepts the evidenced handoff or requests changes. Record
the answer before running `ux-handoff-index`. Required records are
0,3,4,5,6,7 for quick, 0–7 otherwise, dropping 5 for review-only. Every required
record must be nonempty, Gates A/B/C must have human answers and dates, and
verification must have no blockers or missing evidence. Run the deterministic
checker documented in `ux-handoff-index`; it records gaps and return stages in
index.md. Only a complete
index permits a completion activity entry beneath the resolved artifact root.

## Gate interaction contract

At each gate, detect the native question/elicitation tool actually callable in
the current host and mode and use it. If none is available, present one plain-text
Markdown question with evidence and explicit options, then wait for the answer:

**Gate A — Scope:** Given the brief, tier and boundaries in `00-brief.md`, proceed?
Options: approve scope | adjust scope | stop.

**Gate B — Direction:** Given `03-direction.md` (and verified prototypes in explore),
which direction should continue? Options: named direction(s) | adjust | stop.

**Gate C — Sign-off:** Given the handoff, verification and gaps, accept this delivery?
Options: accept | request changes | stop.

Ask only the active gate, one question at a time. A default choice, elapsed time,
tool cancellation, missing answer or model judgement cannot pass a gate. Record
the human's answer and date in 00, 03 or 07 respectively. Scope changes reopen
Gate A; direction changes reopen Gate B and invalidate affected downstream checks.

## SDLC complement

Read the project install registry written by `aiwg use`. sdlc-complete is present
when `sdlc` or `sdlc-complete` is listed. When it is present, reuse its agents as
reviewers and fallbacks and do not ship duplicates: `ux-lead`, `product-designer`,
`accessibility-specialist`, `frontend-specialist` and `react-expert`
(`aiwg show agent <id> --body`). A completed handoff feeds construction
implementation tasks; completed verify results feed test evidence. When those keys are absent, this flow stands alone: do not load those agent files. Stage 5
workers still launch only through `aiwg models resolve`.

## Result

Return tier/mode, stages run/skipped and reasons, capability owners, artifacts,
human gate answers/dates, verification evidence and open gaps. If work cannot
proceed, return stage, capability ID, implementation/availability, input,
expected artifact, checks and pending gate as a routing plan. No worker dispatch,
live pass or handoff completion may be inferred from this plan.
