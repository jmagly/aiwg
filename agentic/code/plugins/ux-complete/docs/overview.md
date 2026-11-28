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

Wave 1 (#4531) ships process and entry points. Capability contracts/defaults
(#4532), stage templates and completeness index (#4533), browser-control live
verification (#4534), SDLC integration (#4535), method content ports (#4536)
and a clean-machine user guide (#4537) follow separately. An unresolved required
capability leaves the run pending; deployment success is not an end-to-end
design validation. The scaffold never claims a missing checker or live pass.

The lifecycle adapts Millstone's ux-studio process; no external plugin content
is included. Future providers may supply optional implementations through the
existing capability-provider mechanism. Proprietary frontend-design content
remains call-only. Existing SDLC UX agents remain owned by sdlc-complete.
