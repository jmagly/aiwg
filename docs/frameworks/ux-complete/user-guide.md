# UX Complete user guide

```text
Design this screen with flow-ux-studio: simplify notification settings for
keyboard users. Use quick tier, slug settings-redesign. Keep existing tokens
and account APIs. Success means every setting is reachable by keyboard and
save/error messages explain what happened. Start with the brief and capability
preflight; ask Gate A before proceeding.
```

UX Complete helps your assistant turn a brief into screens, a build, verified
records and a handoff. The examples below use a fictional settings page.
Replace its inputs with files and constraints from your project. Skill names
are assistant workflows; typing a prompt into the terminal does not run them.

## Prompt with evidence and boundaries

Name the audience, problem, repository, inputs, success measure and permitted
changes. Supply screenshots, local file paths, exports, research notes or an
authorized preview URL. Identify assumptions and missing evidence explicitly.
Choose a short kebab-case slug and keep using it in follow-up sessions.
No paid design account is required.

Ask for the smallest adequate tier, one owner per concern, and a record of
which implementation actually ran. Give the assistant the accepted stage
records when continuing. Ask it to preserve existing tokens and component
patterns, enumerate loading/empty/error states, and separate observed findings
from proposals. Research without supplied evidence produces a research plan
and open questions; it cannot establish user findings.

Before writing records, the assistant resolves the writable artifact root.
Stage records live in `<artifact_root>/ux/settings-redesign/`; product code
stays in the owning repository. An unavailable external artifact root stops
the run. See the terminal reference at the end for setup and discovery.

## Choose depth and mode

| Tier | Use for | Required stages |
|---|---|---|
| quick | One screen, copy change, existing-page review | 0, 3, 4, 5, 6, 7 |
| standard | New multi-screen flow or feature | 0–7 |
| full | Product area, IA change, high-risk UX | 0–7 at full depth |

Review-only skips stage 5 for every tier. Quick records research and structure
as not required. Explore is an option at any tier, rather than a fourth tier.

```text
Run flow-ux-studio in quick review-only mode for the supplied settings screenshot
and settings.html, slug settings-review. Review copy, states and accessibility.
Leave product files unchanged. Record unavailable live checks as gaps, and ask
each human gate when reached. Return findings with severity, evidence and owners.
```

Review-only still needs stage 6 evidence before a complete handoff. A static
critique can be useful while live access is missing; the run stays incomplete.

## Follow the stages and human decisions

| Stage | Record | Work and decision |
|---|---|---|
| 0 | `00-brief.md` | Goal, audience, tier, mode, capability preflight; Gate A confirms scope |
| 1 | `01-research.md` | Standard/full: synthesize supplied research or plan its collection |
| 2 | `02-structure.md` | Standard/full: journeys, IA, screen states; full adds edge-state depth |
| 3 | `03-direction.md` | Audit existing design system, propose tokens/layout; Gate B chooses direction |
| 4 | `04-screens.md` | Screen structures, copy, state specs and design accessibility |
| 5 | `05-build.md` | Approved build and component/performance review; omitted for review-only |
| 6 | `06-verify.md` | Live checks and critique; full adds measurable success criteria |
| 7 | `07-handoff.md` | Specs, owners, risks and evidence; standard/full adds ethics; Gate C signs off |

Gate A confirms tier, slug and scope before downstream work. Gate B approves,
selects or adjusts the direction. Gate C accepts the evidenced handoff or
requests changes. The assistant uses an available native question tool, or
one formatted text question with options, then waits for your answer.
Silence, cancellation, a default option and elapsed time leave gates pending.
Scope changes reopen A; direction changes reopen B and affected checks.

Templates start pending. Keep their field names: each required record needs
`Status: Complete` and `Gaps: none` only after its evidence is complete.
The exact `## Gate A`, `## Gate B` and `## Gate C` sections in 00, 03 and 07
need `Decision: approved`, your actual `Answer`, `By` and `Date` (YYYY-MM-DD).
A selected direction belongs in Answer; do not substitute an invented approval.

## Explore alternatives before choosing

```text
Use flow-ux-studio, standard tier, explore two directions for notification
settings: Compact list and Grouped cards. Use the supplied settings brief,
existing tokens and fixture data, slug settings-explore. After Gate A, create
disposable prototypes, verify both, and prepare an offline share/ review package
before asking Gate B. Finalize only the selected direction, reverify any changes,
then prepare Gate C. Record missing tools or evidence as gaps.
```

Explore runs 0 → (1 → 2) → 3 → provisional 4 → 5 → 6 → Gate B → final 4 → 7.
Each direction gets a thesis, tradeoffs and constraints, standalone fixture-data
HTML under `prototypes/`, and `gallery.html`. These are disposable prototypes.
Gate B follows verification of every direction. Rebuild and reverify changed
behavior or copy before Gate C. Review-only explore instead compares supplied
alternatives and evidence, omits construction and records verification gaps.

The offline `share/` package contains an index, screenshots/phone previews,
feedback helper, annotated direction explainers and README. Check it locally
before delivery. Missing export tooling remains a gap. Prepare it before the
relevant gate for explore or wider-team review.

## Use full depth for larger work

```text
Run flow-ux-studio at full depth for the settings product area, slug settings-full.
Read the supplied research-notes.md and current navigation. Include problem
framing, research gaps, IA, edge states, design-system audit, screen variants,
accessibility, measurable success criteria and ethics. Explain why full depth
is needed. Stop at Gate A with the scoped plan before changing product code.
```

Full increases depth within the same stages. It does not remove gates or
replace missing research with assumptions. If building needs workers, the flow
uses the existing model resolver and a bounded spec with independent checks.
A host unable to spawn workers returns a routing plan to its parent.

## Verify the running page

```text
Use ux-live-verify through browser-driver for the locally served settings preview
and the current run. Apply browser-control-safety before navigation. Inspect
375/768/1280 screenshots, keyboard reachability and focus, axe WCAG 2.2 AA,
console errors and reduced motion. Use only existing local dependencies; leave
network axe disabled. If no browser is callable, write an incomplete result.
Merge evidence into 06-verify.md with one aggregate Blocking line.
```

Deploying browser-control supplies guidance; it does not connect a browser.
A disconnected MCP session can fall back to project-installed Playwright and
an existing browser through browser-control in headless mode. Missing drivers,
review callbacks or scan evidence leave verification incomplete. No implicit
package/browser installation occurs. Local previews follow the same origin
authorization, audit and cleanup policy as remote previews.

Open and inspect each screenshot at widths 375, 768 and 1280, height 900.
Check keyboard focus/order, traps and unreachable controls, console/uncaught
errors, and reduced motion. Axe resolves project-installed axe-core first;
the optional pinned CDN source needs explicit network permission. CSP or scan
failure leaves a gap; accessibility-tree review cannot establish a clean scan.
See [live verification](live-verification.md) for the helper API and evidence.

Critical/serious accessibility violations, keyboard traps, unreachable controls
and broken layouts block handoff. Missing evidence also blocks completion.
Return repairs to stage 5; stop after two failed repair rounds. Review-only
reports findings without editing product code. Preserve one aggregate
`Blocking:` line and one `Evidence gaps:` line in 06, plus a nonempty
`## Verification results` section. Use `none` only after all required checks
have evidence and passed; preserve unresolved findings from other reviews.

## Close and continue in SDLC

```text
Prepare the current run's handoff with ux-handoff. Include per-screen specs,
verified outcomes, remaining risks and owners. Ask Gate C with the evidence.
After my answer is recorded, use ux-handoff-index and show index.md, its gaps
and next action. If anything is missing, return to its stage rather than
marking the run complete.
```

The deterministic checker writes `index.md` and returns complete, incomplete
with gaps, or an execution error. Only a complete result records completion
activity. It checks records and fields; it cannot attest human identity, judge
screenshots or execute a browser. See [handoff index](handoff-index.md).

```text
If this project's install registry contains both ux-complete and sdlc-complete
(or their ux/sdlc aliases), use the completed 07-handoff.md as input to
flow-guided-implementation and attach completed 06-verify.md with Blocking: none
to flow-test-strategy-execution. Treat pending or blocked records as gaps.
Use the existing SDLC UX specialists for review; report what is unavailable.
```

Each framework works alone. With both installed, SDLC discovery/design and
intake touchpoints can offer the studio flow. Existing `ux-lead`,
`product-designer`, `accessibility-specialist`, `frontend-specialist` and
`react-expert` remain SDLC-owned reviewers/fallbacks. UX ships its orchestrator
without duplicating them. When SDLC is absent, do not load those agent files.

## Optional implementations and fallbacks

Fourteen design/build concerns have bundled AIWG defaults, so Intent and Design
are optional. Selection uses exact callable skill names in the current host,
not installed-plugin caches. Copy, critique and handoff prefer Design then
Intent for quick, Intent then Design for standard/full. Other concerns follow
the shipped provider mapping. Record selected and actually executed skills,
attempts, evidence and gaps. Resolution alone is a plan.

Fallback is allowed when a provider is unavailable before execution. Execution
errors, invalid outputs and failed checks are reported without silently
replaying partial work. If the bundled default cannot load, that concern stays
pending. `ux.a11y-live` uses ux-live-verify separately; no design checklist can
replace it. See the [overview](overview.md) for the provider mapping and resolution reference.

Intent (CC0 1.0) and Design (Apache-2.0) methods are adapted into AIWG defaults,
with attribution in the framework NOTICE. frontend-design is call-only for
visual direction or build when its exact skill is callable. Its proprietary
content is never copied or adapted; AIWG's bundled direction/build guidance
remains available without it.

## Terminal and discovery reference

Run from your project root with AIWG installed and your assistant connected.
Node 24 or newer is required. For a source checkout, build its CLI first and
invoke its `bin/aiwg.mjs`; `AIWG_ROOT` below means that installation/check-out
root. Reload your assistant if deployment requests it.

```bash
aiwg use ux
aiwg use browser-control
aiwg artifacts path --json --check-write
aiwg discover "design this screen" --limit 3
aiwg discover "ux review of" --limit 3
aiwg discover "prepare a design handoff" --limit 3
aiwg show skill ux-quickref --body
aiwg show skill flow-ux-studio --body --rules --with-rule-bodies
aiwg show agent ux-studio-orchestrator --body
aiwg discover "UX studio stage" --type template
aiwg show template ux-00-brief-template --body
aiwg show skill ux-live-verify --body
aiwg show agent browser-driver --body
aiwg show rule browser-control-safety --body
aiwg show skill ux-handoff --body
aiwg show skill ux-handoff-index --body
```

The full framework ID `ux-complete` is also accepted. Add `--provider codex`
(or your supported provider) to deployment commands to select the host.
Template IDs are `ux-00-brief-template`, `ux-01-research-template`,
`ux-02-structure-template`, `ux-03-direction-template`, `ux-04-screens-template`,
`ux-05-build-template`, `ux-06-verify-template`, `ux-07-handoff-template` and
`ux-index-template`. Discover and show each by its ID when needed.

After Gate C, run the checker for the chosen slug from the owning project:

```bash
node "$AIWG_ROOT/tools/ux/handoff-index.mjs" settings-redesign
```

Exit 0 means complete, 1 incomplete with index/gaps, 2 execution/routing error.
To add the optional SDLC complement, then inspect its consumers:

```bash
aiwg use sdlc
aiwg show skill flow-guided-implementation --body
aiwg show skill flow-test-strategy-execution --body
```

Read the [overview](overview.md) for framework ownership and installation scope.
