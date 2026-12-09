# Natural voice rollout matrix

“Use my approved writer profile for this article, social post, email, engineering
note and conversation. Show which consumers can apply it and which need a handoff.”

Profiles remain opt-in. **No slice is qualified.** This release records deterministic
engineering behavior only; it has no final human study, live pilot, or measured
live-model cost/latency. English fixtures cover the five channels below. Other
languages are unqualified; accepting Unicode does not demonstrate language quality.

The [machine-readable ledger](https://github.com/jmagly/aiwg/blob/main/agentic/code/addons/voice-framework/channel-rollout.v1.json) enumerates the 18 consumer
families in [#2301 coverage](consumer-coverage.md), with exactly five slices each.
`opt-in` means the named route is available on request, within its stated boundary.
`limited` means explicit instruction export, advisory checking or an external adapter
is required. Neither means measured quality. `qualified` requires separate engineering,
fidelity and human-evaluation artifact digests, reviewed against the preregistration;
schema-valid references alone do not verify the artifacts or their outcomes.

| Consumer | Article | Social | Email | Engineering | Conversation | Route / limit |
| --- | --- | --- | --- | --- | --- | --- |
| shared-api | opt-in | opt-in | opt-in | opt-in | opt-in | callback: Supplied prose callback and final review required; no provider interception. |
| writing-cli | opt-in | opt-in | opt-in | opt-in | opt-in | plan-proofread: Plan exports data; proofreading applies exact authorized edits only; no model generation. |
| voice-apply | opt-in | opt-in | opt-in | opt-in | opt-in | instruction-export: Prompt handoff only; author recognition is unqualified. |
| legacy-voice-tools | limited | limited | limited | limited | limited | instruction-export: No automatic Python channel adapter or author identity inference. |
| writing-quality | limited | limited | limited | limited | limited | instruction-export: Advisory diagnostics do not prove naturalness or truth. |
| legacy-writing-transforms | limited | limited | limited | limited | limited | instruction-export: Legacy transforms do not automatically run channel checks. |
| marketing-writers | limited | limited | limited | limited | limited | instruction-export: Templates cannot enforce final review. |
| marketing-social | limited | limited | limited | limited | limited | instruction-export: Platform weighting and publisher approval are external. |
| marketing-email | limited | limited | limited | limited | limited | instruction-export: No mail delivery integration. |
| marketing-brand | limited | limited | limited | limited | limited | instruction-export: Brand requirements do not infer author identity. |
| marketing-assets | limited | limited | limited | limited | limited | instruction-export: Strategy, scripts and non-prose fields are not automatically rewritten. |
| marketing-other | limited | limited | limited | limited | limited | external-fallback: Explicit per-field channel handoff; no per-agent model validation. |
| provider-launch-copy | limited | limited | limited | limited | limited | instruction-export: Historical publications remain unchanged; no republishing. |
| local-provider-marketing | limited | limited | limited | limited | limited | external-fallback: External adapter role; not a bundled runtime integration. |
| local-social-publisher | limited | limited | limited | limited | limited | external-fallback: Two-record announcement contracts are incompatible until adapted locally. |
| local-neuroframing | limited | limited | limited | limited | limited | external-fallback: External adapter roles are not shipped here. |
| concierge | limited | limited | limited | limited | limited | external-fallback: Keep raw output and explicitly hand off conversation prose; no transparent interception. |
| provider-run | opt-in | opt-in | opt-in | opt-in | opt-in | instruction-export: Resolver exports instructions; caller labels do not verify model execution. |

Publication remains with the existing user/consumer controls. No setting, report,
validator, or callback result grants publication approval. Roll back settings with
the [quickstart recipes](quickstart.md); undo accepted edits separately through the
existing revision review API. A cleared stack affects future operations only.

For model/profile/template changes, run the [slice freshness check](independent-evaluation.md).
Re-run only affected slices plus dependent calibration, retain failures and disagreements
by author/channel/model, and keep limited slices visible. An unpinned stimulus is a
coverage gap. No pooled mean qualifies a failing slice.

Evaluation/release maintainers should review evidence monthly and pattern catalogues
quarterly, and immediately after model, profile, template, prompt or rubric changes.
This is a maintenance cadence, not an installed scheduler. Record the review date,
owner, disagreements and next review in the existing evaluation evidence.
There is no human-authorship guarantee. See the [evidence index](evidence-index.md).
