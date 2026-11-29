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
SDLC integration (#4535) and a clean-machine user guide (#4537) follow
separately. An unresolved required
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

The lifecycle adapts Millstone's ux-studio process. Intent (CC0 1.0) and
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
