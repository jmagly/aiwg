# Writing channel packs

“Adapt this approved article into one Telegram announcement and an email. Keep
my author profile, the technical terms, and the support caveat beside the preview
command. If the caveat cannot fit, return the draft for review.”

“Explain this API in complete sentences. Keep ISO/IEC guidance advisory and keep
my punctuation preferences when changing from an article to an engineering note.”


`applyWritingChannel` is an opt-in wrapper around `applyWritingConsumer`. It resolves the same project, session and invocation output modes, including stored `writer-<id>` profiles, and selects the built-in `channel-<channel>` structure mode. Conflicting structure modes fail under the existing resolver contract. A parsed shared brief preserves claim evidence and permissions across article, social, email, engineering and conversation targets. The channel is passed as the writer-profile task scope, so accepted preferences and overrides for `article`, `social`, `email`, `engineering` or `conversation` apply only to that channel. Channel selection takes precedence over a generic consumer `task` value; it does not persist profile changes. Packs change expression guidance, never evidence confidence. They are advisory, including engineering guidance; they make no standards certification claim.

Supply `channel`, `brief`, the ordinary consumer request, optional constraints and a `transform(content, mode, {pack, brief})` callback. The callback receives each resolved mode through the existing runtime, including protected-literal placeholders; preserve those placeholders. Explicit `constraints.requiredLiterals` and `constraints.cta` are included in that protection, together with any caller `runtime.protectedLiterals`. A complete CTA is therefore hidden as one protected span, including nested inline code or identifiers. Only occurrences already in the input are protected; absent required text is not fabricated. Final channel checks still apply after restoration, including the one-CTA rule. Samples and brief text are data. A changed candidate requires the runtime fidelity checks and an explicit passing `runtime.validateFinal` reviewer. An uncertain or failing reviewer retains the original. This API neither supplies a model nor verifies reviewer independence or factual truth. With no callback, it exports instructions and claims no provider interception. Structured outputs remain unchanged; callers must explicitly select a prose field first.

`channelCheck` reports mechanical constraints on the returned content. `posts` contains exactly one string for eligible prose or is empty if the returned original also violates constraints. It is never publication approval. `constraints.maxCharacters` is a positive caller-supplied limit counted in Unicode code points, including Markdown syntax. It is not a current platform limit or a platform-weighted counter. Use a destination-specific validator where required. `requiredLiterals` retains exact technical terms, caveats, links and qualifications; `forbiddenLiterals` rejects specified internal review wording. These checks are literal, not semantic duplicate detection or proof of complete caveat coverage.

Telegram/Discord require the social pack and a nonempty exact `cta`, occurring exactly once in the same string. There is no separate engagement record. A failed limit or literal check returns the original with empty applied/validated receipts, or throws with `onFailure: 'fail'`. It never shortens output to fit. A valid fallback original can be returned as one post, with fallback still reported. Callers must inspect fallback, channelCheck and their ordinary approval state before handoff.

| Pack | Expression guidance |
| --- | --- |
| Article | Supported detail and useful headings; optional ending without a required recap |
| Social | Self-contained announcement with nearby limitations and same-post CTA |
| Email | Clear purpose and requested action; optional greeting and signoff |
| Engineering | Technical terms, commands, advisory qualifications and uncertainty retained |
| Conversation | Direct complete thoughts; no first-paragraph truncation or forced fragments |

## Explicit action and caveat placement

`constraints.limitationPlacements` accepts `{ action, limitation }` pairs. Both
exact nonempty literals must occur once in the output and in the same paragraph
(blank lines delimit paragraphs; soft line breaks do not). Each pair is protected
during callbacks along with required literals and the CTA. This detects omitted,
repeated and detached support text; it does not prove semantic relevance or count
paraphrased duplicates. Map every necessary caveat explicitly and review meaning.
Unknown constraint fields and malformed constraints are rejected before execution.
The exchange schema is `schemas/artifacts/writing/channel-constraints.v1.schema.json`.

```typescript
import { applyWritingChannel } from 'aiwg';

const result = await applyWritingChannel(article, {
  cwd, frameworkRoot, provider: 'caller', consumer: 'local-announcement',
  format: 'prose', invocationModes: ['writer-project-author'],
  channel: 'social', brief,
  constraints: {
    destination: 'discord', cta: 'Share the workflow to test.',
    maxCharacters: destinationBudget,
    limitationPlacements: [{
      action: 'Run `preview --dry-run`.',
      limitation: 'Support is experimental; authenticated execution remains unqualified.',
    }],
    forbiddenLiterals: ['The campaign should'],
  },
  transform, runtime: { validateFinal },
});
// Inspect channelCheck, state.fallback and existing approval before handoff.
// Without transform: explicit instruction export, not a model invocation.
```

`destinationBudget` is supplied by the caller, not a bundled platform limit.
`validateFinal` must perform the caller's actual final review; a stub passing
reviewer is appropriate only in mechanical tests. `onFailure: 'fail'` is an opt-in
constraint failure policy, never a default gate on advisory writing diagnostics.

## Consumer coverage

The [canonical coverage matrix](../addons/voice-framework/consumer-coverage.md)
lists tracked writing, marketing, provider-launch and Concierge consumers, plus
explicit adapters/fallbacks for project-local provider-marketing, neuroframing and
social-publisher. It separates implementation, deterministic validation and
remaining limitations. Keep strategy, approvals and internal review instructions
outside the publishable prose field. An incompatible two-record chat publisher
requires an explicit local adapter or manual handoff.

Legacy YAML presets keep their existing schema and numeric register controls;
they no longer provide signature phrases to insert. Select a stored writer
profile for identity and a channel pack for structure. Presets are not validated
author profiles. Necessary qualifications, uncertainty and technical terms take
precedence over a nominal length target; endings and greetings remain optional.

## Pilot and validation scope

`test/fixtures/writing/channel-pilots.v1.json` pins OMP and Antigravity article hashes and exact source-excerpt hashes. The proposed chat edits replace a rhetorical quiz and internal campaign review language, retain experimental/support limits beside the preview action, and include the CTA once. They are developer-proposed excerpts awaiting author review, not author-approved outputs, full article rewrites, republished campaigns or live model runs. Source URLs and commands in these drafts describe pinned historical evidence, not freshly verified provider behavior.

Run `npx vitest run --config config/vitest.config.js test/unit/writing/`. The ten synthetic Markdown fixtures in `test/fixtures/writing/channels/` exercise two explicit punctuation profiles across all five channels. They preserve one parsed fact brief, the same technical qualifications, Markdown link and preview caveat. Constraint fixtures include schema/runtime positive and negative cases, and pilot checks cover exact caveat multiplicity and placement. Tests also exercise a deterministic article-to-social-to-email formatting chain and all five channels with two explicitly configured profiles and one shared brief, exact byte preservation without a callback, structured-output bypass, missing final reviewer, character-budget failure, same-post CTA, Unicode counting, Markdown link restoration and technical/advisory literal retention. The pilot checks verify hashes and declared constraints. Deterministic callbacks demonstrate delivery and constraint behavior; they do not evaluate stylistic quality, author recognition or a model-generated article-to-social-to-email chain. Real author-reviewed channel outputs and platform publication integration remain required for those acceptance criteria.

The [paired Qwen/GPT-OSS development run](evidence/channel-model-comparison-2026-09-07.md) exercised twenty matching prompts and the same runtime. Neither model had a joint fidelity/cadence/mode pass. Those failures limit qualification; the channel APIs and deterministic constraints are not proof of natural writing quality.

The callback context still contains the original brief for the consumer to use. When constructing a model prompt from masked transform text, encode or omit duplicate raw representations of protected values in other fields. The development pilot exposed social CTAs twice through a masked source and a raw `constraints.cta`; preserving each marker did not prevent an extra raw CTA. Final multiplicity checks correctly rejected those outputs. Masking is a transformation aid, not data-access isolation.

The [explicit-literal development pilot](evidence/channel-literals-development-2026-09-07.md) records the combined masking intervention and the remaining duplicate raw CTA representation. It improved factual retention in that paired pilot without yielding any joint voice pass.

A [paired core-guidance handoff study](evidence/core-guidance-development-2026-09-07.md) supplied the existing JDS/Darwin companion guidance that the coarse JSON controls cannot encode. It did not establish a voice-quality gain and reduced factual passes in that development slice. Supplying more descriptive guidance is not a qualified remedy by itself.

The [TinyStyler mechanism trial](evidence/tinystyler-development-2026-09-07.md) and [bounded expression-edit comparison](evidence/expression-edits-development-2026-09-07.md) did not establish joint voice passes. Paragraph-range addressing improved proposal applicability on four follow-up cases; factual and cadence review remain separate obligations.

Current-model evaluation follows the [model eligibility record](evidence/model-eligibility.md). GPT-OSS20b reports are historical debugging evidence and do not qualify current model-family coverage.

The [current Qwen/Gemma expression study](evidence/current-model-expression-2026-09-07.md) records three primary-reviewed Qwen joint passes, remaining semantic failures, and Gemma edit-format failures. It does not establish full channel qualification.
