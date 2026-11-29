# UX provider resolution

The framework manifest's `configuration.providerImplementations` points to
`$AIWG_ROOT/agentic/code/frameworks/ux-complete/provider-implementations.json`.
Like LaunchDarkly's CI/CD seam, this is an agent-interpreted mapping with an
optional offline host-hook runner, not a global CLI executor or a new config root.
Contracts reuse `OpsCapability` from ops-complete, as cicd-complete does.
Read a concern contract at `capabilities/<id>.yaml` under this framework root.
Discover its default using the exact ID as a trigger, then load with
`aiwg show skill ux-copy --body` (substitute the mapped default skill).

## Selection and execution

1. Read the current host's exact **callable skill inventory**. Installation or
   enablement alone does not establish callability. An empty/unknown inventory
   means no optional providers. Do not inspect installation caches.
2. For the concern and tier, select the first callable provider entry in the
   mapping's ordered `providers` list whose `tiers` includes the tier.
   Select exactly one skill. Otherwise use the entry's bundled AIWG `skill`.
   Load the AIWG body via show or its canonical framework path and follow it
   in the current session if the host has no skill invocation tool.
3. Pass `brief`, `tier`, `context` (supplied source references, screen IDs,
   approved decisions and owning repository when building) and `artifact_path`.
   Resolve the artifact root first. Each contract defines its concern output
   in `spec.description`; the selected skill must deliver that concern even
   if it normally covers several concerns. No whole-flow second owner is added.
4. Invoke through the provider's own supported skill surface, or follow the
   bundled AIWG skill. Adapt its output to `summary`, `artifact_path`,
   `evidence` (reference strings) and `gaps` (unresolved strings). Preserve
   other concerns when writing a shared stage record.
5. Record requested ID, tier, selected provider/skill, availability reason,
   attempts, **actual executed** provider/skill, output references and gaps.
   Resolution alone is a plan. `executed` means the invocation returned a
   contract-shaped result, never that verification, gates or handoff passed.

An invocation surface may reject a skill before execution, for example after
an inventory becomes stale. Mark that attempt unavailable, exclude it and try
the next candidate, ending with AIWG. Never silently replay partial work or
fallback after an execution error, invalid result or failed check.
If the default cannot be loaded, stop that concern and return a pending plan.

## Optional host-hook runner

Load `scripts/capabilities.mjs` from the framework root. It exports:

- `resolveImplementation(id, { tier, callableSkills })`: selection only,
  returning capability, tier, provider, skill and reason, or null for unknown IDs.
- `runCapability(id, input, host)`: validates input/output, awaits
  `host.invokeSkill(skill, input, implementation)` and returns implementation,
  attempts and result. The host provides `callableSkills` as exact names.
- `ImplementationUnavailableError`: the hook may throw this **only before a
  skill starts**. Other errors propagate; invalid outputs do not trigger replay.

The runner reads only its adjacent mapping. It has no network, cache discovery,
artifact persistence or model execution. Host adapters own loading, invocation,
artifact-root enforcement and gate interaction. Invoke each selected skill once
per concern/screen scope. Preserve runner attempts in the stage routing record.

## Defaults and provider order

Optional provider skills stay call-only. Adapted methods live in the bundled
defaults; upstream skill files are not shipped. See `NOTICE` in this framework.
For copy, critique and handoff: quick prefers Design, then Intent; standard/full
prefer Intent, then Design. Other rows use the listed order at every tier.
No exact callable match means AIWG, including for non-Claude hosts.

| Capability | Bundled default | Optional skills in base order |
|---|---|---|
| `ux.problem-framing` | `ux-problem-framing` | `intent:strategize` |
| `ux.research` | `ux-research` | `design:research-synthesis`, `intent:investigate`, `design:user-research` |
| `ux.flows-ia` | `ux-flows-ia` | `intent:journey`, `intent:organize` |
| `ux.edge-states` | `ux-edge-states` | `intent:fortify`, `design:design-handoff` |
| `ux.visual-direction` | `ux-visual-direction` | `frontend-design:frontend-design` |
| `ux.design-system` | `ux-design-system` | `design:design-system` |
| `ux.copy` | `ux-copy` | `design:ux-copy`, `intent:articulate` |
| `ux.wireframes` | `ux-wireframes` | `intent:wireframe` |
| `ux.build` | `ux-build` | `frontend-design:frontend-design` |
| `ux.a11y-design` | `ux-a11y-design` | `intent:include`, `design:accessibility-review` |
| `ux.critique` | `ux-critique` | `design:design-critique`, `intent:evaluate` |
| `ux.metrics` | `ux-metrics` | `intent:measure` |
| `ux.handoff` | `ux-handoff` | `design:design-handoff`, `intent:specify` |
| `ux.ethics` | `ux-ethics` | `intent:specify`, `intent:evaluate` |

`ux.a11y-live` is reserved for `ux-live-verify` on browser-control (#4534).
It has no design-checklist fallback. The resolver returns null until that slice
supplies its own implementation; do not call this runner for live verification.
Quick needs only the concerns used by the flow; skipped stages stay not required.
A plugin-free run can execute every design/build concern using bundled defaults.
A complete run still requires human gates, live evidence and the handoff index
(#4533); a synthetic host-hook test proves dispatch, not an executed UX design.

## Overlap and licensing

Each contract carries an `overlap-rule` annotation. Copy runs once per screen;
visual direction creates proposed tokens after design-system audit; build owns
component/performance review. Design accessibility and runtime accessibility
remain distinct. Handoff packages records and links ethics findings without
re-running that review; the index owns completeness.
Existing SDLC specialists stay in sdlc-complete (#4535 integration).

Intent and Design remain optional callable providers. #4536 adapted their
methods into the bundled defaults where those defaults were thin, with
attribution in `NOTICE`. frontend-design is integration-only: call its
installed skill for a constrained visual plan or approved build, never copy
its content. The bundled visual-direction and build skills are original
AIWG guidance.
