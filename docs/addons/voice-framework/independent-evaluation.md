# Independent voice evaluation

> "Prepare blind comparisons of these consented authors' drafts, keep authors and readers separate, and show where metrics disagree with people."

> "Check whether this voice metric follows topic instead of author, and report diversity across comparable writing tasks."

Use the existing writing evaluation API and `writing evaluate` command. They prepare
and analyze supplied study records without contacting models or human judges.
A passing fixture or complete design does not establish human-rated writing quality.

The study separates development authors, final authors, enrollment documents and
heldout tasks. Run the duplicate guard before fitting profiles or selectors. Freeze
all eight rules/voice-description/exemplar conditions, the four workflow baselines,
selector ablations, tokenizer limits, model snapshots, decoding and prompt versions.
Use at least two generation families; one provider/snapshot must have one consistent family label, so aliases cannot supply a second family; model judges must be independent of extraction.

## Procedure

1. Pilot on development authors. Use observed missingness, agreement and author
   dependence to justify sample size and numerical thresholds. Preregister after
   the pilot and before accessing final outcomes. There is no default 65% target
   or powered 60-brief design. About 200 blind pairs is only a planning starting
   point from the reference procedure, not a proven minimum.
2. Call `buildBlindVoicePairs` with two stimuli from one author/task, registered
   human judges, a seed, maximum word-count ratio and `flag` or `drop` policy.
   Save `packets` separately from `privateKeyMap`; only packets go to raters.
   Complete four-judge blocks balance positions for a pair within each role.
   Incomplete blocks can be imbalanced; text can itself disclose a condition.
3. Freeze a task-specific rubric and its reference materials. Rate factual
   fidelity, author authenticity, intended-reader suitability, effort, preservation
   and diversity separately. Authors judge their own fit; intended readers judge
   usefulness. A model cannot supply author self-report. Keep actual editing time
   and interventions distinct from perceived effort.
4. Record ties and missing ratings with reasons. Repeat judge runs with swapped
   positions. Bind human and model labels to the same packet/rubric hash. Supply
   the sealed key only to the analyst after labeling ends.
5. Use `scoreVoiceCalibration` for percent agreement (reported as a 0–1 fraction),
   Cohen's kappa, matched/unmatched lengths, position bias, swapped-order
   inconsistency and own-family preference relative to the human baseline.
   Repeated presentations of one comparison count once toward the minimum pair
   count. Intervals resample authors, not individual texts. Undefined kappa and
   sparse uncertainty remain null.
6. Recalibrate for a changed model snapshot, prompt, profile, rubric or channel.
   `threshold-met` means only the caller's registered agreement thresholds were
   reached on the supplied matched reader comparisons. Every result is advisory.

## Rubric anchors

Select scales and anchor details for the task before labeling. These example
anchors are editorial guidance, not an evidence-derived release threshold.

| Dimension | Low | Middle | High |
| --- | --- | --- | --- |
| Factual fidelity | Unsupported claim or changed condition | Values retained, qualifier uncertain | Supported facts, limits and uncertainty retained |
| Author authenticity | Author would not claim the draft | Mixed fit | Author accepts fit to approved samples |
| Reader suitability | Reader cannot perform task | Task possible with friction | Intended reader completes task clearly |
| Effort | High time/interventions | Moderate | Low time/interventions, no sacrificed fidelity |
| Within-author preservation | Habits lost across topics | Some consistency | Author-specific habits retained without copying |
| Between-author diversity | Authors converge in matched tasks | Partial distinction | Meaningful distinctions survive matched tasks |

Quote supporting spans and explain uncertainty. Do not substitute “sounds human”,
“sounds like AI”, detector scores or verbosity for any criterion. Collect objective
editing effort alongside the rating. Different directions or scales need explicit
conversion rules; never combine dimensions into one unexplained quality number.

## Command reference

```sh
aiwg writing evaluate --input study.json --json
aiwg writing evaluate --input study.json --calibration calibration.json --json
```

`--input` is required; `--calibration` adds a frozen calibration record; `--json`
returns the versioned report. Without it, a concise advisory summary is printed.
The command reads files, writes nothing, works headlessly, and has the same behavior
with global `--dry-run`. Findings and unmet design checks do not change exit status;
invalid input or I/O fails. There is no detector or diversity fail-on option.

Schemas ship under `$AIWG_ROOT/schemas/writing/voice-evaluation-*.v1.schema.json`.
The full API contract, formula, limitations and study handoff are described in
`$AIWG_ROOT/docs/voice/evaluation-protocol.md`. No human study or paid evaluation
is performed by these commands. Human labeling and independent calibration remain
required before claiming measured quality, demographic fairness or naturalness.

## Change trigger

“Show which author/channel/model slices are stale after this profile or template update.”

```sh
aiwg writing evaluate --input study.json --current current.json --json
```

Attach optional `snapshots` to the existing study. Each row records `sliceId`,
`authorId`, `channel`, `consumer`, `language`, `stimulusIds`, and `model`, `profile`,
`template` pins, each `{ "id": "...", "sha256": "<64 lowercase hex>" }`.
The model digest is `evaluationHash(JSON.stringify(modelDescriptor))` using the
parsed manifest's model object, which includes provider, family, snapshot,
decoding and prompt hash. Bind each stimulus to the same final author and model.
Hash the exact approved profile and template artifact bytes, retaining those files
with the run. Pin compiled/effective instructions as part of the template artifact
if they affect output. Caller-supplied hashes do not verify provider execution.

`current.json` follows `voice-evaluation-current.v1.schema.json`:
`{ "schemaVersion": 1, "models": [...], "profiles": [...], "templates": [...] }`.
Each list uses the same pin shape; identities must be unique within its list. Keep
stable IDs when changing contents; removed/renamed IDs report missing evidence.
The API is `assessEvaluationFreshness(study, current)` or
`analyzeVoiceEvaluation(study, calibration, current)`, exported from `aiwg`.

The report adds `reevaluation` with per-slice author, channel, consumer, language,
model/profile/template IDs, `stale`, and explicit reasons (`model-changed`,
`profile-changed`, `template-changed`, their `-missing` counterparts, or
`current-not-supplied`). Unpinned generated stimuli remain coverage gaps. Legacy
studies remain readable and report missing snapshots rather than qualification.
Schema-valid, unchanged pins mean only unchanged declared inputs, never a quality
verdict. Re-run affected slices and dependent calibration after changes; prompt and
decoding changes enter the model pin, while rubric/validator/selector changes still
require the existing manual review triggers in the protocol.

Review evidence monthly, patterns quarterly, and both before release. Maintainers
record the owner/date, adverse outcomes, disagreements and next review in study
handoffs; this cadence does not install a scheduler or contact reviewers. Report
measured live cost/latency and voluntary language/channel scope with release evidence.
Do not invent those measurements from deterministic fixtures or promise authorship.
