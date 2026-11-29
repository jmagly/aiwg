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
`ux.a11y-live` remains owned by #4534; no static checklist proves live success.
A complete run also needs human gates and the #4533 handoff index.

## Follow-up slices

| Issue | Ownership |
|---|---|
| #4532 | Shipped: capability contracts, AIWG defaults and optional provider mappings. |
| #4533 | Shipped: stage templates and deterministic handoff completeness index. |
| #4534 | Live verification on browser-control and axe-core strategy. |
| #4535 | Complementary sdlc-complete touchpoints without duplicate UX agents. |
| #4536 | Selected method adaptations with license attribution; optional integrations. |
| #4537 | User guide and clean-machine validation. |

Stage records resolve beneath the artifact root returned by
`aiwg artifacts path --json --check-write`, in `ux/<slug>/`.
Product code belongs in its owning repository. Existing SDLC specialists
remain owned by sdlc-complete; this framework adds only its orchestrator.

Nine stage/index templates are discoverable with
`aiwg discover "UX studio stage" --type template`. After Gate C load
`ux-handoff-index` to check required records, human answers/dates and verification
gaps. Its runner writes a routed index and only records completion on a pass.

The lifecycle is adapted from Millstone's ux-studio process. Optional providers
are selected through capability discovery, never by reading installed caches.
No third-party plugin content is included. frontend-design content is call-only
when available through a registered provider; it is never copied or adapted.
See `$AIWG_ROOT/docs/frameworks/ux-complete/overview.md` for deployment boundaries.
