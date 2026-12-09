# Channel consumer coverage

“Turn this article into one Discord announcement and an email using the same
writer profile. Keep the support caveat beside the preview command.”

Select author identity and channel independently. Use `applyWritingChannel` for
participating prose callbacks; otherwise export its instructions and review the
result explicitly. No provider response interception or publishing is implied.

Inventory: tracked source at `ed4a41b6`, issue #2301. Groups below enumerate
consumer families and their concrete entry points; generated plugin copies inherit
the canonical route. Validation is deterministic unless explicitly stated.

| Consumer / source relative to `$AIWG_ROOT` | Implementation or explicit fallback | Validation | Remaining limitation |
| --- | --- | --- | --- |
| `src/writing/writing-channels.ts`, `writing-consumer.ts` | Shared profile/brief, five independent structure packs | Writing channel and consumer suites | Supplied callback and final reviewer required for changed prose |
| `src/cli/handlers/writing.ts` (`writing plan`, `proofread`) | Plan selects channel; proofread retains exact authorized edits | Writing CLI and brief suites | Planning exports data; no model execution |
| `voice-framework/skills/voice-apply` and `voices/templates/*.yaml` | Shared-brief handoff; presets supply register, stored writer supplies identity | Channel fixtures and template contract tests | No author recognition qualification |
| `voice-framework/skills/{voice-analyze,voice-create,voice-blend}` and Python scripts | Legacy profile attachment; explicit channel instruction export | Existing profile/migration suites | Numeric analysis is not author identity; no automatic Python adapter; the minimal parser without PyYAML is not full YAML (inline arrays are unsupported), so use full YAML parsing or the shared TypeScript writer path |
| `writing-quality/{agents,skills/ai-pattern-detection}`; `src/writing/{validation-engine,contextual-diagnostics,structural-patterns,pattern-library,validation-rules}.ts` | Advisory diagnostic handoff after final prose | Owning writing and pattern fixtures | Diagnostics never prove naturalness or factual truth |
| `src/writing/{prompt-optimizer,prompt-templates,content-diversifier,example-generator,voice-analyzer,voice-calibration}.ts` | Explicit instruction export before proposed rewrite | Existing owning suites | Legacy transforms do not automatically run channel checks |
| Marketing `agents/{content-writer,copywriter}`, `templates/content/*` | Article/email pack handoff; shared facts and separate editorial metadata | Channel fixtures; template guidance | Templates alone cannot enforce final review |
| Marketing `agents/social-media-specialist`, `skills/social-strategy`, `templates/social/*` | Social pack, one announcement/CTA, explicit destination budget | Both chat destinations; Unicode/link/overflow fixtures | Platform weighted counting and publisher approval external |
| Marketing `agents/email-marketer`, `skills/email-campaign`, `templates/email/*` | Email pack; greeting/signoff optional; retain caveats | Article→social→email fixtures | No mail delivery integration |
| Marketing `templates/brand/*`, `skills/{brand-identity-refinement,brand-review,brand-compliance}` | Brand requirements separate from writer preferences; instruction fallback | Documentation review | No automatic brand-to-author inference |
| Marketing `skills/{asset-production,creative-brief,content-planning,pr-launch,sales-enablement,video-production}`, remaining advertising/PR/event/product-marketing templates | Select article/social/email/engineering per prose field, then explicit handoff | Shared API fixtures; documentation review | Strategy, scripts and non-prose fields are not rewritten automatically |
| Other marketing prose: remaining `agents/*`, `skills/*`, `templates/*` | Explicit fallback: select a channel for each prose field and hand off instructions; preserve strategy and structured fields | Common API fixtures only; no per-agent model validation | Unlisted or new consumers must use this fallback until explicitly wired |
| Provider-launch copy: `docs/releases/v2026.9.3-announcement.md` and other release announcements, `docs/providers/{omp,antigravity}*.md` | Preserve historical publication; propose edits separately through social/article pack | Existing OMP/Antigravity proposed excerpt fixtures plus placement checks | Full external launch articles referenced by fixtures are absent from this repository; no republishing |
| Project-local `provider-marketing` | Documented adapter maps approved facts/limitations to brief and action placements | Proposed pilot fixtures | External strategy/review instructions stay in metadata; no copied strategy implementation |
| Project-local `social-publisher`, `prepare-social-dataset`, `publish-social-{post,thread}` | Explicit manual fallback; adapter must keep one chat record | One-post API fixtures | Two-record announcement/engagement contracts are incompatible until changed locally |
| Project-local neuroframing `voice-theme-adapter`, `blog-post`, `social-thread`, `outbound-sequence`, `campaign-packet`, `content-system` | Map rhetorical choices to optional structure; shared writer and brief take precedence | Documentation review only | Not shipped here; no runtime integration claimed |
| Concierge `tools/daemon/concierge/response-translator.mjs`, `addons/daemon/{agents/concierge.md,behaviors/concierge.behavior.md}`, `behaviors/concierge/BEHAVIOR.md` | Explicit fallback: retain raw output (`raw: true`/`verbose: true`), then conversation handoff | API conversation fixtures; raw bypass inspected | Legacy summarization/hedging rules unchanged; no transparent interception |
| `src/cli/handlers/run.ts`, output-mode runtime and provider launch | Existing resolver and instruction export | Consumer/output-mode suites | Provider labels are caller supplied, not verified model evidence |

Addon paths above are under `agentic/code/addons/`; marketing paths under
`agentic/code/frameworks/media-marketing-kit/`. Project-local names are adapter
roles observed in the earlier inventory, not files bundled by this release.

## External adapter boundary

Keep strategy, approval, idempotency, checksums and publication credentials in the
local owner. Supply a parsed writing brief, `writer-<id>`, channel, and explicit
constraints to `applyWritingChannel`. Map each action/caveat pair to
`limitationPlacements: [{ action, limitation }]`; each exact literal must appear
once in the same paragraph. This is a mechanical placement contract, not semantic
support verification. Keep internal campaign review notes out of the prose field;
use `forbiddenLiterals` for known review wording. Never silently delete those notes
from an already approved publication. Failed constraints retain the original for
review or throw only when the caller selects `onFailure: 'fail'`.

Run final fidelity and channel checks after each expression pass. A one-post chat
adapter must reject an incompatible two-record destination contract explicitly.
No strategy code, publisher calls or current article changes ship here.
