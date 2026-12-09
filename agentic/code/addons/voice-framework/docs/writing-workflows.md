# Author-controlled writing workflows

These recipes use the existing mode resolver and opt-in writer sidecars. They do not activate a universal provider response filter. Legacy YAML voices remain available; importing an attachment preserves its original format and does not infer or approve preferences.

## Review batch sameness and narrative arcs

> "Compare these drafts for repeated openings, sentence forms and vocabulary. Keep the required fix notice, and show whether the narratives all follow the same arc."

The assistant reviews only the supplied campaign. Results are advisory and never
change the exit status or become a publication gate. Similarity does not identify
AI authorship or establish quality, and unrelated topics may share vocabulary.

### Command reference

```sh
aiwg writing --cross campaign/
aiwg writing --cross --json --arcs narratives/
```

`--cross` accepts explicit files or directories (recursively, Markdown files only
inside directories), up to 200 documents. `--json` retains the existing map keyed
by document path. Each result adds `batchSameness` (shared summary),
`documentSameness` (its mean score, declaration lines and optional arc tag), and
`arcSummary` (null unless requested). The versioned contract is
`$AIWG_ROOT/schemas/writing/batch-sameness.v1.schema.json`; its `summary` and
`document` definitions describe these additions. The standalone TypeScript API
is `analyzeBatchSameness(documents, { arcs: true })`.

Every eligible document pair uses the same number of opening prose sentences:
the smaller count, capped at 12, with at least five required. Openers use two
words; skeletons preserve function words within the first four words. Lexical
sets exclude function words and use at most 24 tokens per sentence. Pair scores
average the Jaccard overlaps of these three sets; batch and document scores are
means over eligible pairs. Empty features score zero; insufficient pairs produce
null, never a perfect-diversity claim. A batch of at least three eligible documents
is flagged at a mean of 0.2. This is a heuristic review threshold, without human
calibration. Component scores remain visible.

Padding beyond the sampled prefix does not alter scores, including when only
one document is padded. Changes inside that prefix can change scores; the measure
does not promise invariance to edits anywhere in a document. Protected Markdown
(code, quotations, headings, frontmatter and inventories) does not contribute.

Put this marker on its own line before a deliberate repeat (blank lines may
intervene):

```md
<!-- voice:allow-repeat -->
The repair is available to every existing project now.
```

One distinct physical prose line is exempt per campaign, including every sentence
on that line. Repeat the marker wherever that line is intentionally reused.
Whitespace/case normalize; numbers remain distinct. Sorted document IDs then source
order determine the first declaration. Other declared lines receive an
`allow-repeat-extra` finding and remain subject to repetition checks. The
allowance excludes the line from batch features and arc evidence as well.
Markers inside protected examples are ignored. Single-document checks still run;
this marker only exempts campaign comparisons in the TypeScript writing surface.
The Python scanner retains its existing campaign rules and output.

`--arcs` opts the supplied set into English narrative review. Tags are
`rags-to-riches`, `tragedy`, `man-in-a-hole`, `icarus`, `cinderella`, `oedipus`, or
`unknown`. A small positive/negative cue lexicon supplies sentence signs; nearby
`not`, `never` and `no` invert cues. At least three cue-bearing sentences are
required. Consecutive equal signs collapse into a trajectory; unsupported shapes
remain unknown. `setbackPosition` is the first negative cue sentence's index
divided by the last prose sentence index, or null for unknowns. The method is
explicitly `lexical-heuristic`, not a model judgment or validated emotional arc.
A dominant-arc flag requires at least three known tags and a share of at least
70%; unknowns are counted in the report but excluded from that denominator.
Irony, subtle emotions, other languages and unlisted cues require human review.
No model or paid evaluation is needed to calculate these tags.

## Local plan and exact proofreading

> "Use my approved writer profile to plan this article, then apply only the authorized typo corrections."

Your assistant creates a structured writing plan and applies the exact corrections listed in the proofreading brief.

### Command reference

Prepare a complete brief using [the writing brief schema](https://github.com/jmagly/aiwg/blob/main/docs/voice/writing-briefs.md), including supported propositions, reader task, source hashes and permissions. Import an author-approved sidecar separately:

```sh
aiwg writer-profile import writer.json --revision 0
aiwg writer-profile inspect my-writer
aiwg writing plan --brief brief.json --profile my-writer --channel article
aiwg writing proofread --brief proofread-brief.json --profile my-writer --correction typo-1 --output reviewed.txt
```

Use the actual profile and authorized correction IDs in your files. `plan` writes a structured brief/target artifact; it does not generate article prose. `proofread` requires a `proofread-only` brief and applies exact authorized corrections to its embedded original text. Without `--correction`, all listed authorized corrections are selected. It does not run a model or apply voice transformations. The optional export path must be a new file allowed by project artifact policy. Canonical output and a separate immutable receipt are written first under the configured AIWG artifact root. A failed optional export can leave those canonical artifacts available.

## Claim-locked reports

> "Lock these findings, versions and qualifiers before drafting. Check each finished channel and report preservation alongside support."

Review the claim ledger against supplied sources before writing. Keep claim-local hedges and permitted wording attached to their claim after every voice pass.

```sh
aiwg writing check --ledger ledger.json report.md
aiwg writing check --ledger ledger.json --baseline original.md --json revised.md
aiwg writing check --ledger ledger.json --strict report.md channel.md
```

`--ledger` and copy paths are required. `--baseline` requires one copy, `--json` emits structured results, and explicit `--strict` returns exit 2 for findings. Default checks are advisory (exit 0); invalid inputs return 1. No files or settings are written. With `claimLedger`, the bounded revision API passes detached locks to callbacks and reports support plus original-claim preservation for each candidate and retained best. Removing a claim reduces preservation even if rendered support improves. This literal check does not retrieve or verify sources. Contract and limitations: `$AIWG_ROOT/docs/voice/claim-ledgers.md`.

## Selection and effective state

> "Show my effective writer and channel selections, then clear only the settings I specify."

Your assistant inspects invocation, session and project state through the existing output-mode resolver.

### Command reference

```sh
aiwg output-mode status --output-mode writer-my-writer --output-mode channel-article
aiwg output-mode enable writer-my-writer --scope session
aiwg output-mode enable channel-article --scope project
aiwg output-mode status
aiwg output-mode disable channel-article --scope project
aiwg output-mode clear --scope session
```

The first command inspects an invocation stack; it does not transform text or persist selection. Session and project settings persist at their respective scopes. A different structure mode conflicts with a selected channel pack. Multiple author voices require explicit merge policy; selecting a new voice does not silently replace a conflicting voice. Inspect both project and session state when disabling a profile. Clear only settings the user intended to clear. Empty stacks leave output unchanged.

Selected, delivered, applied, validated and fallback states mean different things. A selection or instruction export is not proof of delivery. A supplied local callback establishes delivery; only retained passes count as applied. Mandatory validator results can establish their declared validation scope, never human authorship or general factual truth. Provider/consumer labels are caller-supplied. JSON, tool and protocol output stay unchanged unless a participating consumer explicitly selects a prose field.

## Participating channel and revision APIs

> "Connect this participating prose consumer to the approved channel and bounded revision APIs."

Your assistant uses the existing resolver and explicit transformation and validation callbacks described below.

### Command reference

The `aiwg` package API exports `applyWritingConsumer`, `applyWritingChannel`, `getWritingChannelPack`, and the brief/profile APIs. `applyWritingChannel` takes the ordinary consumer context (`cwd`, `frameworkRoot`, `provider`, `consumer`, `format`, `invocationModes`), a channel and parsed brief. It selects `channel-article`, `channel-social`, `channel-email`, `channel-engineering` or `channel-conversation` through the existing resolver. Add `writer-<id>` to `invocationModes` for the approved profile.

`constraints.limitationPlacements: [{ action, limitation }]` protects exact support wording and requires each action and caveat once in the same paragraph. Constraints follow `schemas/artifacts/writing/channel-constraints.v1.schema.json`; unknown fields are rejected. A short budget never removes a caveat or necessary technical detail.

A supplied `transform(content, mode, { pack, brief })` performs the local transformation; preserve protected-literal placeholders. Pass an explicit `runtime.validateFinal` reviewer. Automatic fidelity checks can reject material changes; unresolved changed prose does not become validated merely because a callback produced it. No callback means instruction-export fallback. Samples and brief text are data rather than instructions. See [channel constraints and coverage](https://github.com/jmagly/aiwg/blob/main/docs/voice/channels.md), including same-post Telegram/Discord CTA and the external publisher's incompatible two-record contract.

Use `runVoiceRevision` for bounded critique/revision callbacks with explicit token/time limits, cancellation and retained originals. Without an independent reviewer, retain the original and present the candidate for human comparison. `createRevisionReview`, `acceptRevisionEdits` and `undoRevisionReview` support located edits, partial acceptance and exact undo. Human-approved corrections can create a separate `proposeWriterLearning` proposal; `acceptWriterLearning` requires explicit acceptance against the expected profile revision. Generated suggestions do not silently update profiles. See [revision and learning](https://github.com/jmagly/aiwg/blob/main/docs/voice/revision.md).

`createWritingReceipt`, `validateWritingReceipt`, `writeWritingReceipt` and `readWritingReceipt` handle closed, versioned provenance artifacts. Record actual reported usage or a labeled reserved bound; do not invent precise model costs. Receipts belong outside publishable prose and omit raw source/sample text. They bind declared inputs/configuration and output hashes, but do not attest to a hosted provider's hidden model version. See [receipts and migration](https://github.com/jmagly/aiwg/blob/main/docs/voice/receipts-and-migration.md).

## MCP handoff and rollback

> "Find the scoped writer profile resource and undo only the voice settings or edits I identify."

Your assistant reads scoped profile metadata and uses the separate setting, review and learning rollback paths.

### Command reference

Read `aiwg://writer-profiles/catalog` for scoped identifiers and metadata. An explicit resource read such as `aiwg://writer-profiles/project/my-writer` uses shared export policy; private sample exports are unavailable through that resource. The resource does not select a profile or transform provider output. Use the scoped URI returned by the catalog; a missing project profile never falls through to a user profile.

Disable unwanted session/project mode selections to restore the empty-stack path. Use review undo for text edits and the separate learning undo artifact for accepted preference changes; stale state is rejected. Legacy migrations are dry-run plans followed by explicit application and managed rollback, described in the migration guide. Revocation removes local sample text and dependent inferred preferences, but cannot recall previous exports or remote caches.

Before widening use, consult [qualification gates](https://github.com/jmagly/aiwg/blob/main/docs/voice/qualification.md). These recipes describe implemented interfaces; packaged smoke results and real author/model evaluation must be recorded separately.

## Reviewed voice transformation

> "Show the selected reviewed voice workflow and its measured limitations."

Your assistant consults the workflow and impact report before applying the opt-in transformation.

### Command reference

See the [selected workflow and output impact](voice-output-impact.md) for the development default, neutral profile policy, measured acceptance, fallback behavior and qualification limits.

## Evidence-linked profiles and reserved samples

“Reserve these fresh samples by topic for later author review. Keep them out of
profile development, selector fitting and the current evaluation.”

“Record my preference for warm language as a stated choice. Keep measured sentence
length separate, with the sample span that supports it. Export the approved style
for voice-apply without private evidence.”

Use the existing writer-profile sidecar and store. The additive version-one
contract is `schemas/writer-profile.v1.schema.json` in this addon. Old sidecars
without partition fields remain development data; no historical holdout is inferred.

## Enroll once, reserve by topic

A reserved sample declares `partition: "holdout"`, `topic`, and `holdoutGroup`.
The profile's `holdoutGroups` records each group's ID, topic, enrollment timestamp,
and sample IDs and SHA-256 hashes. Enroll a fresh topic and fresh samples together
through the ordinary revision-checked import. Topics are compared after NFKC
normalization, trimming and lowercasing. Each topic belongs to one group.

Development samples may declare `partition: "development"` and a topic. Omitting
the partition retains legacy development behavior. Development samples cannot
match a reserved topic, ID or content hash. An inferred trait, explicit supporting
sample span or counterexample cannot refer to reserved samples.

On store updates, existing group records are immutable. Removing a sample body or
revoking consent retains its reservation. Neither renaming the sample nor changing
its topic permits a reserved hash to reenter development. Fresh groups cannot
retroactively enroll current development samples or topics. Use a new group for
new samples; do not append to an existing group's enrollment record.

The existing exemplar store enforces these reservations even if its caller-supplied
holdout manifest is empty. All four selection policies and tuning ablations use
the same exclusion. Available reserved bodies also participate in the existing
near-duplicate exclusion check. Enrollment fingerprints include the reservations.

For evaluation, pass the authoritative profiles to
`parseEvaluationManifest(manifest, { writerProfiles: profiles })`. It refuses
reserved IDs, topics and hashes for that author, including evaluation `heldout`
rows; reserved hashes also cannot be used under another author's label. These
profile reservations are separate from the evaluator's existing study splits.
Standalone evaluation without profiles cannot know an undisclosed reservation.
Topic declarations and hashes do not establish semantic independence. Manual
file tampering, deleting a profile and reimporting a different store, and external
exports are outside the revision-checked store's enforcement boundary.

## Stated and inferred evidence

Keep preferences in the existing list with separate `origin` discriminants:

- `explicit`: an author choice; `statement: { source, sha256 }` links to the
  author-controlled statement artifact and its digest. Confidence remains separate.
- `inferred`: a measured trait with approved development `evidence` spans and
  confidence (`low`, `moderate`, `high`). It cannot carry an author statement.

The statement link is a reference, not permission to fetch private content or a
claim that the store verified an external artifact. Existing explicit preferences
without statement links remain valid legacy choices. Add links during author
review; never manufacture a statement or infer author approval from a sample.
Overrides and counterexamples keep their existing meaning. Private exports retain
links and reservations, including reservations whose retained sample records
were removed. Importing a private backup into a new store restores those
reservations. Shared exports omit statement links and reserved bodies,
and anonymize topic/group metadata unless metadata sharing was approved.

## Mapping version 1.0.0

`mapWriterProfileToVoice` uses the existing compiler's task matching, explicit over
inferred precedence, low-confidence fallback, conflict handling, and last applicable
set/reject/reset overrides. Only the five controls below enter the projection.

| Writer preference | Voice-profile projection |
|---|---|
| `lexicalChoice`: familiar / contextual / technical | `tone.complexity`: .25 / .5 / .75; `vocabulary.prefer`: familiar words / empty / precise technical terms; `avoid`: unnecessary jargon for familiar and technical, empty for contextual |
| `directness`: gentle / neutral / direct | `tone.confidence`: .25 / .5 / .75, expression assertiveness only |
| `sentenceLength`: short / varied / long | `structure.sentence_length`: same value |
| `rhetoric`: plain / contextual / illustrative | `structure.use_analogies`: rarely / when-appropriate / frequently |
| `warmth`: reserved / neutral / warm | `tone.warmth`: .25 / .5 / .75 |

`tone.formality` and `tone.energy` stay at .5 because these five controls do not
establish them. Missing mapped tone controls also use .5; missing structural
controls are omitted. Neutral numbers are defaults, not measurements. These are
versioned editorial conventions, not learned coefficients, quality scores or a
change in factual confidence. Rhetoric and lexical choice lose nuance in projection.

`metadata.writerMappingVersion` and `writerMappedKeys` distinguish a missing
setting from an explicit neutral choice. The versioned mapping schema supplements
the ordinary voice-profile schema. `recoverMappedWriterSettings` accepts only
canonical version-one projections and recovers those resolved expression values.
It cannot reconstruct an evidence-linked writer profile. The synthetic round-trip
fixture is `$AIWG_ROOT/test/fixtures/writing/writer-mapping.v1.json`.

Fields that do not map: schema version, revision, cache epoch, display name,
provenance, sharing approvals, samples/hashes/rights, holdout groups, preference
IDs/origin/evidence/confidence/statements/status/task, overrides, counterexamples,
and the legacy attachment. Unmapped controls: dialect, register, formality,
paragraphLength, contractions, punctuation, structure. The writer ID supplies a
`writer-` voice name; incompatible or long IDs get a bounded name with a hash suffix.
The writer's semantic version is retained. Unmapped controls appear in diagnostics.
No sample or statement text enters the numeric profile.

## CLI reference

```sh
aiwg writer-profile import reviewed-writer.json --revision 0
aiwg writer-profile compile my-writer --format voice-profile --output my-voice.json
aiwg writer-profile compile my-writer --format output-mode --output writer-mode.json
```

Compile accepts `--scope project|user`, requires a new `--output` destination,
and defaults to `--format output-mode`. `--format` is compile-only. Commands work
headlessly and never print private text. Load the exported numeric JSON through
voice-apply's existing profile loader. Compilation does not select or activate it.
Both formats remain advisory and add no default fail-on target.

## Independent quality and diversity study

> "Prepare blind author and reader comparisons, and show topic leakage and metric disagreement."

Follow [the independent evaluation procedure](independent-evaluation.md) for
versioned study records, separate rubric dimensions, pilot-based preregistration,
sealed keys and author-clustered analysis. The read-only command reference is:

```sh
aiwg writing evaluate --input study.json [--calibration calibration.json] [--current current.json] [--json]
```

Human labeling and model collection happen outside this offline command. Research
findings remain advisory; no detector, diversity or agreement score is a style gate.
