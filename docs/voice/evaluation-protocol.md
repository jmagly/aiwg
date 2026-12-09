# Voice evaluation protocol v1

> "Compare these authors across heldout topics without revealing which condition produced each draft."

> "Show diversity, factual fidelity, editing effort and reader fit separately, including missing data and metric disagreement."

Use the offline study and calibration records below. This prepares comparisons and
analyzes supplied evidence; human labeling and actual model runs remain separate.


`src/writing/voice-evaluation.ts` provides study preparation and descriptive analysis helpers for #2302. It has not run a human study, calibrated a metric, performed a power analysis or established improved writing quality. The checked-in fixture is synthetic. A complete design receipt is not a quality verdict. Actual pilot data, consented author samples, intended-reader judgments and independent metric calibration remain required.

## Prepare the private corpus

Use `parseEvaluationManifest` to freeze document IDs, author IDs, topics, development/enrollment/heldout membership and SHA-256 hashes of exact UTF-8 text. Development authors and final authors must be disjoint. Final authors supply separate enrollment and heldout documents. Supply the entire intended corpus; undisclosed contamination cannot be detected. Keep the manifest private because it contains source text.

The declared `normalized-word-trigram-jaccard-v1` duplicate guard normalizes Unicode and case, extracts word trigrams, and rejects exact normalized matches or Jaccard overlap at the caller's justified threshold. It applies to every pair, including within a partition. Run it **before** fitting profiles, descriptors or selectors, and remove flagged duplicates rather than optimizing the threshold on final outcomes. This lexical check misses paraphrases, translations and diluted copied passages and may reject common boilerplate. Review ambiguous duplicates independently and record exclusions. It does not establish semantic independence.

Record both control relationships explicitly: same author across different topics, and different authors writing on the same topic. The parser validates those relationships. `auditEvaluationControls` consumes similarity scores keyed to declared control pairs; a negative `authorMinusTopic` reports a topic-following signal. Missing controls return null rather than a clean bill of health. `measureEvaluationControls` computes the surface metric and a deliberately topic-sensitive word-Jaccard negative control. These are descriptive diagnostics, not calibrated leakage tests or causal evidence. Keep comparable genre, task and length where possible. Hash the frozen enrollment/test manifest and selector policies. Learn retrieval policy and tune thresholds exclusively on development authors. Use [equal-budget exemplar ablations](exemplar-selection.md) for random, style-varied, length-matched and topic-matched policies at multiple sample counts; do not choose a winner on heldout authors.

Only voluntarily author-supplied language and proficiency strata are supported. Missing values remain `not-supplied`. Do not infer ethnicity, nationality, demographic group or proficiency from prose. Obtain author consent for the intended study use, handling and retention before enrolling private text.

## Pilot, preregister, then collect final results

Run a pilot with development authors to estimate feasibility, rating reliability, missingness and within-author dependence. Archive its data, analysis and findings under a content hash. `preregisterEvaluation` records that hash, pilot author IDs, completion time, later registration time, frozen manifest hash, numerical decision thresholds with separate justifications, planned author count, sample-size justification, primary outcomes, analysis plan, selector-policy hash and budget/tokenizer identity. There are no built-in 65% or 60-brief defaults. A synthetic fixture value is never a recommended threshold or a power calculation.

Use the pilot to justify precision/power assumptions and feasible author recruitment. Specify exclusions, stopping rules, missing-data handling, multiplicity, paired contrasts, confidence level, bootstrap iterations/seed and any subgroup minimum sizes before final collection. Preserve registration versions and explain deviations. Freeze the manifest with an independent data custodian where heldout text must remain unseen by developers. The API requires the declaration `finalDataNotAccessed: true`; it cannot attest to chronology, consent, independence or the truth of that declaration. A hash of a claimed pilot artifact is not proof that the pilot occurred.

Record at least two generation model families with provider, exact model snapshot, decoding settings and prompt hash. Record extraction models separately. One provider/snapshot must have one consistent family label; aliases cannot count as different families. Judge models require an independent human calibration artifact and self-preference audit artifact, and cannot share an extraction model family or the same provider-plus-snapshot identity, even under different family labels. This conservative family check does not establish institutional or statistical independence. Audit judge preference for outputs from its own family and report family-specific disagreements. Prefer blind human author and intended-reader ratings as separate reference outcomes.

## Conditions and workflows

`EVALUATION_CONDITIONS` enumerates all eight combinations:

| ID | Rules | Voice description | Exemplars |
| --- | --- | --- | --- |
| r0v0e0 | off | off | off |
| r0v0e1 | off | off | on |
| r0v1e0 | off | on | off |
| r0v1e1 | off | on | on |
| r1v0e0 | on | off | off |
| r1v0e1 | on | off | on |
| r1v1e0 | on | on | off |
| r1v1e1 | on | on | on |

Cross these conditions with heldout tasks and each generation family in the notes-conditioned comparison. Separately label `unassisted`, `minimal-editing`, `notes-plus-author-edits`, and `notes-plus-exemplars-plus-author-edits` workflows. Do not count a minimally edited baseline as the missing notes-conditioned r0v0e0 arm. Capture author editing time, intervention count and final author approval as study data; the harness does not simulate author editing.

Each stimulus records its heldout-document ID, author/task IDs, generated text/hash, condition, workflow, model, genre, length band, editing strength and measured budget/tokenizer. Use the same supported propositions and task requirements for every arm. Keep actual tokenizer measurement artifacts with the run; a caller-supplied `budgetUsed` number is not independently measured by this harness. Freeze equal budget limits and reserve surrounding prompt overhead consistently. `evaluationDesignReadiness` checks model-family coverage, condition coverage for each heldout document/family, workflow presence, controls, planned author count and matching budget/tokenizer records. It does not check that every workflow has equally many observations, prove equal computational cost or enforce collection stopping rules. It always returns `humanEvaluation` and `qualityVerdict` as `not-established`.

## Blind judgment packets

Call `createBlindEvaluationPackets` for one author/task block with a recorded seed, stimuli and judge role assignments. It returns two separate artifacts:

- `packets`: opaque packet IDs, role, position labels and prose only. Supply these to judges.
- `privateKeyMap`: judge IDs and label-to-stimulus/condition/model mappings. Keep this with the data custodian; never send the whole return object to judges.

Seeded ordering, Latin-square rotations and alternating reversed blocks operate separately for authors and readers. Every complete 2N-judge block balances positions and reversal for N stimuli. Incomplete blocks can be imbalanced; inspect counts and use the preregistered allocation plan. Authors ordinarily rate their own material, so exact population balance may require repeated tasks rather than multiple fictitious author identities. Text itself may disclose a condition or author; blind metadata is not proof of successful blinding. Use neutral task instructions, preserve model-independent display and ask judges whether they recognized a condition. Keep that response separate from outcome ratings.

Pairwise studies can use two-stimulus blocks with swapped label order. Record ties explicitly and do not convert missing judgments into ties or zero scores. The library prepares data and never contacts judges.

## Ratings and analysis

`EvaluationRating` records stimulus, author and judge IDs, author/reader role, dimension, numeric value or null, explicit tie flag and a required reason for missing scores. Register scale anchors and direction before collecting data; the API intentionally does not impose a universal rating scale. `summarizeEvaluationRatings` counts missing observations and ties separately and keeps author and reader roles separate. It rejects duplicate stimulus/judge/role/dimension observations. Pass `{ manifest, stimuli, assignments }` as the second argument to `summarizeEvaluationRatings` for assignment-bound ingestion. Register human judges in `manifest.humanJudges` with their permitted role; author judges also require their final-author ID. Model judges permit only the `reader` role; they cannot supply author self-report. Manifest-bound summaries label `judgeKind` as `human` or `model` and reject any call mixing those kinds, including mixed assignment rosters. Analyze model diagnostics and human reader outcomes in separate calls. Without manifest context, judge kind remains `unknown` and must not be presented as verified human evidence. The ingestion checks the judge registry, role, stimulus author and assignment identity, rejects unassigned observations, and represents absent assigned responses as missing with reason `assigned-rating-not-returned`. Assignments list `stimulusId`, `judgeId`, `role` and `dimension`; derive them from the private packet map and the preregistered rubric before collecting ratings. Keep that roster complete and frozen with the study custodian. These are caller-declared assignments, not authenticated attendance records.

Without an assignment roster, summaries return `missingnessCompleteness: unknown`: a zero count means no explicit null rows were supplied, not that every assigned judge responded. With a roster they return `declared-assignments`. Supplying a manifest without assignments still validates registered judges and roles. Standalone summaries without context validate row structure only. Its pooled arithmetic means are descriptive only; do not use them for text-level significance tests.

Rate these dimensions separately:

- Factual fidelity: retained supported facts, limitations and uncertainty; unsupported additions.
- Author authenticity: the author's own judgment of fit and willingness to claim the writing.
- Reader suitability: intended readers' task success, clarity and appropriateness.
- Effort: measured time/interventions and separately anchored perceived effort.
- Within-author preservation: heldout cross-topic consistency, without rewarding copied phrases.
- Between-author diversity: meaningful distinction after controlling topic, genre and length.

`bootstrapAuthorMeans` first averages observed values within each author, then resamples whole authors with replacement. Authors receive equal weight even with unequal text counts. It returns a deterministic percentile interval, excludes authors with only missing values and returns no interval when fewer than two observed authors remain. For condition effects, first form preregistered paired differences within author/task, then pass author-cluster rows for that contrast. The helper does not manufacture pairings, impute missingness, adjust multiple testing or replace an adequate sample-size analysis. Very small author counts produce unreliable intervals even when a numeric interval can be computed.

`summarizeEvaluationByStratum` reuses the manifest-bound author/model/heldout-document/output-hash/workflow checks before processing ratings, validates judges and roles, and accepts an optional `assignments` list in its options to account for absent responses. Its missingness completeness follows the same explicit status as the aggregate helper. It produces descriptive author-cluster estimates by condition, workflow, genre, length band, editing strength, voluntary language/proficiency and generation model family. Filter to the preregistered contrast before inference; marginal summaries pool other factors and cannot estimate causal effects. Report cell counts and missingness, avoid publishing identifying small strata, and leave sparse comparisons unresolved. Use `measureVoiceDiversity` for the bounded surface measure described below, or preregister an independent diversity measure/human rubric. A human dimension label alone does not compute diversity.

`reportMetricDisagreement` compares human and metric categorical outcomes under a caller-supplied, independently calibrated decision rule and human-reference hash. It reports missing pairs, ties, disagreement IDs and rate without choosing a winning source. Analyze disagreement by author/topic/model/voluntary strata using the private join keys. Calibration must use independent human reference data; these APIs record the declaration rather than verify the artifact. Do not compare arbitrary raw similarity and rating scales directly. Optional detectors remain research diagnostics only: no authorship certification, publication gate or personal-voice threshold follows from their scores.

## Study handoff and validation

The study custodian still needs to supply: consented development/final authors and documents; a real pilot and sample-size justification; signed-off preregistration; frozen generation and independent judge artifacts; actual model outputs/token accounting; blind author and intended-reader ratings; author-edit effort records; calibrated metrics and self-preference audit; author-cluster analysis with limitations. Report failures and missingness as well as gains. No human-rated improvement is claimed until those records exist.

`test/fixtures/writing/evaluation-leakage.v1.json` contains only developer-authored synthetic documents and injected copies. Run `npx vitest run test/unit/writing/voice-evaluation.test.ts` for partition contamination, circular judges, temporal declarations, label rotations, missing ratings/ties, clustered resampling, model coverage, budgets and disagreement. Passing deterministic tests establishes bounded implementation behavior, not human-rated quality, demographic fairness or universal naturalness.

## Offline command and package API

```sh
aiwg writing evaluate --input study.json --json
aiwg writing evaluate --input study.json --calibration calibration.json --current current.json --json
```

`--input` requires a `voice-evaluation-study.v1.schema.json` record containing
`manifest`, `preregistration`, `stimuli`, `ratings`, the complete `assignments`
roster and `bootstrap: { seed, iterations, confidence }`. Register assignments even
when no ratings have returned. `--calibration` optionally supplies the independent
calibration record. `--json` prints the full versioned report; the default prints
a concise summary. `--current` compares declared model/profile/template pins and reports stale slices; see the [snapshot contract](../addons/voice-framework/independent-evaluation.md#change-trigger). Global `--dry-run` has identical read-only behavior. Invalid
records/I/O fail; advisory findings, missing data and incomplete design return
success. There is no fail-on flag or authorship certificate. Errors omit prose.

The package root exports `analyzeVoiceEvaluation`, `buildBlindVoicePairs`,
`voiceReviewPacketHash`, `scoreVoiceCalibration`, `voiceStyleDistance`,
`measureVoiceDiversity`, `measureEvaluationControls`, `auditEvaluationControls`
and the record schemas alongside the existing evaluation helpers. JSON schemas
ship under `schemas/writing/voice-evaluation-*.v1.schema.json`. Regenerate them with
`./node_modules/.bin/tsx tools/writing/evaluation-schemas.ts` after schema edits.
Positive synthetic study/calibration fixtures and an invalid record are under
`test/fixtures/writing/`; they contain no observed human or provider outcomes.

Optionally attach `selectorAblations` to the study: each row declares development
`authorId`, `strategy`, `sampleCount`, the frozen `selectorPoliciesSha256`, and
`budget: { limit, used, tokenizerId, tokenizerVersion }`. Adapt receipts from
`runExemplarAblation` to these fields, using an actual verified token counter.
The reporter checks all four policies at two or more counts per declared author,
rejects final-author tuning and unequal frozen limits/tokenizers, and reports
absent/incomplete evidence separately. Equal limits do not imply equal tokens
consumed or verify caller-supplied usage. There is no inferred selector winner.

## Deterministic diversity diagnostic

`surface-style-v1` is an uncalibrated, transparent surface diagnostic. Normalize
Unicode to NFKC; extract Unicode letter/mark/number runs. The seven features are
mean word length divided by 20; words per sentence divided by 60; and counts of
commas, semicolons, question marks, exclamation marks and blank-line paragraph
breaks divided by word count. Sentence boundaries are runs of `. ! ? 。 ！ ？`;
each feature is capped at one. Distance is mean absolute feature difference.
The scale constants define this metric version, not evidence-based thresholds.
Texts without word tokens yield null. Segmentation and length behave differently
across languages, especially scripts without word spaces; do not infer proficiency.

Preservation is one minus distance between the heldout original and its output.
Between-author diversity averages distances to other authors' outputs sharing
source topic, condition, workflow, genre, length band, editing strength, voluntary
language/proficiency and model family. Different task IDs may implement the same
topic across authors. No eligible peer yields a missing value. For both metrics,
first average within author, then bootstrap authors through `bootstrapAuthorMeans`.
Report the same marginal axes as human ratings, with missing counts, observation
counts, excluded authors and null intervals for fewer than two observed authors.
No topic embeddings, detector or model calls are made. This limited feature set
can miss voice distinctions, saturate and conflate length/style; it cannot measure
meaning, factual accuracy, author acceptance or reader task success.

## Calibration handoff

See the addon [independent evaluation procedure](../addons/voice-framework/independent-evaluation.md)
for rubric anchors. Call `buildBlindVoicePairs` on two stimuli from one author/task
with explicit seed, `maxLengthRatio` and `lengthPolicy: flag|drop`. The return object
contains both public packets and a private key: distribute **only** `packets`.
Hash `JSON.stringify(privateKeyMap)` for `privateKeySha256`; this binds supplied
content but does not encrypt or attest custody. Freeze a rubric version and hash
that includes all task instructions, reference samples and supporting facts.
`voiceReviewPacketHash(blind, rubric)` binds the public packets and that rubric.
Human/model receipt hashes must equal this digest; keep the actual packet too.

A calibration record supplies the frozen manifest hash, creation/collection times,
independent-human-reference declaration, rubric, registered model `judgeId`, blind
bundle, separate `humanLabels`/`judgeLabels`, and bootstrap settings. Each label is
`{ packetId, choice: option-1|option-2|tie|null, missingReason? }`. Null requires a
reason; omitted assigned rows remain missing. Bind exact human-label JSON to
`humanReferenceSha256`. A `threshold` is null until preregistered; otherwise it
requires pilot hash/completion time, later registration time before collection,
minimum distinct comparisons, minimum agreement fraction and minimum kappa.

`scoreVoiceCalibration` reports agreement fraction and kappa separately for each
human reference role and for all/matched/unmatched lengths. The role identifies
the human reference, never model author self-report. Replicated presentations
count once toward minimum comparisons; author-cluster intervals describe agreement,
not text-independent significance. It exposes disagreement packet IDs, missing
rows, ties, first-position preference and inconsistent choices in reversed orders.
Own-family preference is computed only when exactly one output shares the judge's
family, relative to human choice on the same observed pairs (ties are retained as
non-own choices). Pooled bias diagnostics are descriptive; inspect role-specific
agreement and preregister contrasts. `threshold-met` uses matched intended-reader
pairs only, remains advisory, and does not authenticate the claimed calibration
or establish writing quality. Recalibrate whenever model/prompt, rubric, profile
or domain changes. Hashes detect changed supplied content, not dishonest replacements.

The conductor must still conduct a development-author pilot, justify recruitment
and uncertainty, preregister, collect the full eight-condition/two-family model
outputs plus workflow baselines and actual author edits, recruit consenting authors
and intended readers, then seal and label packets. About 200 blind pairs is a
working planning number from the prototype procedure, not a proven minimum.
Choose the final count and numeric thresholds after the pilot. Save actual model
provider/snapshot/decoding/prompt versions and token-accounting evidence; synthetic
fixture identities are not provider versions. Collect independent human calibration
and own-family/position audit runs on the frozen evidence. Final aggregation is:

```sh
aiwg writing evaluate --input /path/to/private/study.final.json --calibration /path/to/private/calibration.final.json --json > /path/to/private/evaluation.final.json
```

This exact command evaluates collected records; it does not launch providers or
simulate author edits or human participation. No live experiment has been run by
this implementation. REF-2452 supports separating preservation/diversity with
moderate product-claim confidence; REF-2453/2454 bound imitation and postediting
by task/model/author; REF-2455/2456 motivate optional detector diagnostics with
language/time bias limits. REF-2459 is practitioner guidance, not controlled
quality or power evidence. The pinned evidence ledger and its confidence remain
the authority; editorial anchors and product acceptance are separate decisions.
