# UX Complete: scaffold and lifecycle

Install with `aiwg use ux-complete` (alias `ux`), adding `--provider <provider>`
for your AI tool. The package uses the existing framework deployment and
discovery mechanisms. `ux-quickref` is a kernel entry point; fetch the standard
flow with `aiwg show skill flow-ux-studio --body --rules --with-rule-bodies`.

Try “design this screen”, “ux review of” or “prepare a design handoff” with
`aiwg discover`. The flow and `ux-studio-orchestrator` route by capability ID
instead of depending on a particular plugin or provider's tools.

| Depth | Stages | Intended work |
|---|---|---|
| quick | 0, 3–7 | One screen, copy change, existing-page review |
| standard | 0–7 | New multi-screen flow |
| full | 0–7 in depth | Product area, IA change, high-risk UX |

Review-only omits build. Explore compares verified prototypes before choosing
a direction. Gates A/B/C require human decisions about scope, direction and
sign-off through an available native question tool, with a formatted text
fallback. No answer leaves a gate pending.

Run `aiwg artifacts path --json --check-write` before writing stage records,
then use `ux/<slug>/` beneath its `artifact_root`. Keep product code in the
owning repository. Worker builders resolve their launch with `aiwg models resolve`.
Hosts without worker spawning return a routing plan for the parent.

Wave 1 (#4531) ships process and entry points; #4532 adds capability contracts
and defaults. #4536 adapts Intent and Design methods into those defaults;
attribution is `$AIWG_ROOT/agentic/code/frameworks/ux-complete/NOTICE`.
Stage templates and the completeness index (#4533) are shipped.
Live verification (#4534) ships as `ux-live-verify` through browser-control.
The SDLC complement (#4535) is shipped. The [prompt-led user guide](user-guide.md) (#4537) covers setup,
tiers, gates, review packages and fallbacks. An unresolved required
capability leaves the run pending; deployment success is not an end-to-end
design validation. The scaffold never claims a missing checker or live pass.

Capability contracts (#4532) now ship with fourteen AIWG default skills for
the design/build concerns. Load a default using `aiwg show skill ux-copy --body`
(substitute the concern). The manifest's provider mapping prefers exact callable
Intent/Design skills, or frontend-design for direction/build; otherwise it uses
AIWG. Copy, critique and handoff prefer Design for quick, Intent for standard/full.
Each concern has one owner and an overlap rule; invocation reports the actual
skill executed. Read
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/skills/flow-ux-studio/references/provider-resolution.md`
for the contracts, host-hook runner and fallback boundary. Provider selection
does not prove a run passed its gates, live checks or completeness index.

The lifecycle adapts an earlier internal ux-studio process. Intent (CC0 1.0) and
Design (Apache-2.0) methods are adapted into the bundled defaults and
credited in the framework `NOTICE`. Optional providers still supply callable
implementations through the existing capability-provider mechanism.
Proprietary frontend-design content remains call-only and is not adapted.
Existing SDLC UX agents remain owned by sdlc-complete.

Stage templates for 00–07 and index, plus the tested `ux-handoff-index` checker
(#4533), are now shipped. Discover them with
`aiwg discover "UX studio stage" --type template`. The checker resolves external
artifact roots, records incomplete gaps, and only completes after required
records, human gates and verification are clear. Details:
`$AIWG_ROOT/docs/frameworks/ux-complete/handoff-index.md`.

Live verification (#4534) now ships as `ux-live-verify` through browser-control.
It captures inspected screenshots at 375/768/1280, keyboard paths, project-first
axe WCAG 2.2 AA scans, console errors and reduced motion. Missing driver or
evidence leaves verification incomplete. See [Live UX verification](live-verification.md)
for headless fallback, the optional pinned CDN dependency and stage 6 blockers.

## Complement with sdlc-complete

Each framework works alone. Complement applies only when the other is installed.

Read the project install registry written by `aiwg use`. ux-complete is present
when `ux` or `ux-complete` is listed. sdlc-complete is present when `sdlc` or
`sdlc-complete` is listed. If the other key is absent, do not load that
framework's skills, agents or templates.

When both are installed:

- `dualtrack-discovery-design`, UX Lead (`ux-lead`), Product Designer
  (`product-designer`), `intake-start`, `intake-wizard` and
  `flow-iteration-dual-track` offer `flow-ux-studio` for UI work
  (`aiwg show skill flow-ux-studio --body`).
- A completed handoff (`07-handoff.md`) becomes implementation tasks in
  `flow-guided-implementation`. A pending handoff is not a task source.
- Completed verify results (`06-verify.md`, Blocking none) attach as test
  evidence in `flow-test-strategy-execution`. Pending or blocked verification
  is a gap, not a pass. Live verification is the `ux-live-verify` skill, named
  on the stage 6 template Blocking line.
- ux-complete does not ship `ux-lead`, `product-designer`,
  `accessibility-specialist`, `frontend-specialist` or `react-expert`. Those
  sdlc-complete agents are reviewers and fallbacks
  (`aiwg show agent <id> --body`).
- Stage 5 worker builders launch with `aiwg models resolve`.
