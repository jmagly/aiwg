# Evaluator evidence and calibration

Agreement is not proof. Same-vendor and cross-vendor models can share errors;
observed family diversity is a selection constraint, not statistical independence.
Consequential claims require an executable check against the acceptance criteria
or explicit acceptance by an accountable human. Record the check or acceptance
reference and retain unresolved disagreements.

When using multiple reviewers, prefer independent voting (commit initial answers
before exposing others' judgments), or structured review with diverse initial
answers and confidence calibrated against ground truth, over plain debate.
Preserve initial answers, revisions, dissent and the final acceptance basis.
Do not claim reduced human-review time from the papers below.

Every reviewer, judge and voter must receive the same full evidence packet:
acceptance criteria, relevant source and output, check results, and available
supporting evidence. Minimize unrelated context, never evidence needed to judge
the same claim. Partial-information agreement is not consensus. Record a packet
digest per recipient; flag missing or different packets and exclude the entire
affected panel from agreement statistics. Matching digests establish equality,
not that a packet is complete or that the judgments are correct.

## Existing review owners

The #3316 inventory searched `src/`, `schemas/`, `agentic/code/` and `docs/`, then
checked the repository for delegation-brief/final-review gate terminology:

| Surface | Existing owner and extension |
| --- | --- |
| Durable review | `schemas/decision/DecisionReview.schema.json`; `src/decision/review/{types,validate,service,store}.ts`. Each decision can carry `evaluation`; it is bound to the matching append-only event. |
| Test review and findings | `agentic/code/addons/testing-quality/schemas/test-review.v1.schema.json`, `lib/{contracts,assessment,workspace}.mjs`, and `templates/test-review.md`. `spec.evaluation` survives the existing artifact builder, document loader and create-only writer. Findings retain their existing status/severity fields. |
| Qualification approval | `QualificationReviewRecord` in `src/decision/qualification/gate-evidence.ts`. Optional `evaluation` is validated and retained by the existing qualification runner's digest-bound artifact copy. |
| Study review | `schemas/decision/D17StudyReview.v1.schema.json` and comparative-replay review packets hold human study judgments; preserve their study-specific ground-truth protocols. |
| Model selection | `src/models/resolver.ts`: `reviewOf` and `requireDifferentFamily` require unambiguous observed lineage. `src/smiths/context-pipeline/parallelism-section.ts` emits the guidance. |
| Orchestration guidance | SDLC `rules/sdlc-orchestration.md`, `skills/artifact-orchestration/SKILL.md`, `agents/code-reviewer.md`, orchestrator architecture docs, and aiwg-utils `prompts/core/multi-agent-pattern.md`. |

No separately named findings-ledger schema or #3167 delegation-brief/final-review
gate was present in this checkout. Do not infer that those gates ran from a model
resolution or a review verdict. This change extends existing review records.

## Recording a review

All added fields are optional so historical records remain valid. For new model
reviews, populate `evaluation.evaluatorModel`, `evaluatorVendor` and
`evaluatorFamily` from observed runtime identity; never infer them from CLI names
or requested aliases. Omit unavailable facts or record `unknown` explicitly.
Human-only acceptance can omit model identity.

Record `acceptanceCriteriaRef` as the exact criteria document/version or digest
reference. `disagreements` lists `claimRef`, `generatorPosition`,
`evaluatorPosition`, and optional `resolutionRef` pointing to the executable check
or human acceptance. An empty list means no recorded disagreements, not proof of
correctness. After material fixes, create a new review with fresh source/outcome
bindings and set `reReviewOf` to the earlier review/decision reference; retain the
old evidence. A pending durable review can instead append a new proposal and a
fresh decision referencing its earlier decision. Existing approvals do not cover
an edited proposal.

Use `DecisionReviewService.decide(scope, id, decision, rationale, evaluation)`;
metadata is stored with that evaluator's decision and event. Test review builders
pass it in `spec.evaluation`; qualification approvals use top-level `evaluation`.
Populate `evidencePacketDigest` with `sha256:<64 lowercase hex digits>` for the
complete packet actually delivered, using a frozen byte representation or
`reviewDigest(packet)` for the review API's canonical JSON representation. Use the
same representation for every recipient. `reviewEvidencePacketAgreement(review)`
compares decisions for the current proposal only; its `eligible` and `flags`
must gate downstream agreement statistics. Missing historical digests remain
valid records but are ineligible. Approval authority and quorum are unchanged.
This metadata does not authenticate model identity, satisfy human quorum, or
execute checks by itself. Store only approved projections/references, never raw
private reasoning or credentials.

## Calibration procedure

Keep one report per exact evaluator configuration using the template below in
the configured artifact store, alongside existing evaluation reports. Resolve the
artifact root through `aiwg artifacts path --json --check-write` before writing.
This is a procedure and blank template; no evaluator is calibrated by this change.
Use authorized cached outputs or synthetic fixtures for an offline rehearsal;
paid calls are not part of this procedure's implementation.

1. Freeze the evaluator model snapshot, observed vendor/family, prompt and rubric
   hashes, tools/retrieval context, decoding settings and acceptance threshold.
   Pin the generator configuration separately. Any material change requires a new
   report; do not pool configurations.
   Freeze the full evidence packet and record its delivered digest per judge.
   Flag missing/different packets before calculating agreement; retain raw votes
   and costs while excluding every affected episode/criterion panel.
2. Pin a held-out set and ground-truth version/digest with an executable oracle or
   independent human adjudication. Separate development/tuning data from this
   set. Define task slices, correctness rules, abstention handling, minimum sample
   sizes and release thresholds before inspecting outcomes. Hide labels from both
   models and reviewers until their judgments are committed.
3. Preserve generator answers and blind evaluator initial answers against the
   same items, before showing generator answers or other reviewers' votes. Then
   record evaluator accept/reject/abstain judgments of generator output separately.
   Keep per-item correctness labels, wrong-answer identities and disagreements.
   Do not substitute agreement for ground truth.
4. Report the paired correctness table overall and per slice. With G = generator
   wrong and E = evaluator initial answer wrong, report `P(E | G) = n(G and E) /
   n(G)`, plus `P(same wrong answer | G and E)` for discrete answers under a
   preregistered equivalence rule. Also report `P(evaluator accepts | G)` as the
   false-acceptance rate; it is a different measurement. Include counts,
   denominators, uncertainty method/intervals, missing data and abstentions.
   A zero denominator is undefined; small samples cannot establish independence.
5. Compare against the frozen thresholds, record failed slices and limitations,
   link executable checks and human disposition, and set the report's status.
   Hold consequential use when evidence is insufficient. Recalibrate after model,
   prompt, rubric, tool, threshold or task-distribution changes. Link each material
   fix's re-review to the previous review and its applicable calibration report.

## Alternative annotator substitution (#4557)

The existing `tools/eval` calibration archive supports varying human panels through
an optional `substitution` protocol in `CalibrationStudy`. This is a narrower
question than accuracy: can one fixed judge substitute for a typical annotator
within a tolerance on the observed pool? No adjudicated label or fixed annotator
pairing is required for this measurement. Human labels remain operator-sourced.

Before inspecting outcomes, declare the evaluator ID and configuration digest,
`method: hierarchical-paired-percentile`, `metric: exact-agreement`, a uint32
`seed`, `resamples` (at least 100), one-sided `alpha` (between 0 and 0.5),
`min_items` (at least 2), `min_panel` (at least 2), and `tolerances`, mapping each
tested criterion ID to a nonnegative agreement margin at most 1. The minimums are
structural requirements, not a power analysis; choose adequate sample sizes and
resamples per study. No default tolerance is supplied. The protocol is included in
the existing frozen study commitment and names the exact evaluator configuration;
do not change it after observing labels. A digest binds content, not the date of
predeclaration; retain the operator's independent study registration.

On eligible held-out items, the statistic is the equally weighted mean of
`agreement(judge, human reference) - agreement(alternative human, human reference)`.
For each item, average the first term over its assessed human labels and the
second over all ordered pairs of distinct annotators. Exact categorical agreement
is used for binary, ordinal and nominal criteria; numeric rubric weights do not
enter this test. This explicitly scoped implementation does not claim reproduction
of the paper's empirical results or establish accuracy.

Each bootstrap replicate samples items with replacement, then independently samples
the original number of human labels with replacement within each selected item.
Recompute both terms from that same resampled panel, retaining the judge's fixed
vote. Human pairs use distinct slots; resampled slots can contain the same original
annotator's label. Item weights remain equal when panel sizes differ. Report the
empirical inverse-CDF `alpha` quantile (nearest rank, no interpolation) of the
paired differences. Substitution is `supported` only if that lower quantile is
strictly greater than `-tolerance`; equality is `not supported`. This is a
criterion-level one-sided percentile decision, without a simultaneous claim across
criteria. A failed decision is not proof that the judge is worse.

Preserve all archived attempts. The existing validated retry rule selects a completed
vote once per item; provider failures, missing votes, partials and abstentions are
excluded, with counts retained. `CANNOT_ASSESS` and `NOT_APPLICABLE` human labels
do not become assessed panel labels. Count excluded labels, unavailable judge
votes and panels below the declared minimum separately. Results apply only to
eligible items; exclusions can bias the pool. Unlisted criterion tolerances or
too few eligible items yield `insufficient evidence` and null estimates/quantiles.
Reports retain eligible item counts, human-label and distinct-annotator counts,
panel-size ranges, the declared protocol and its digest, and this scope caveat:

> Substitution is relative to the observed pool; not ground truth.

For #4240, a `supported` result can satisfy the human-comparison evidence requirement
for the specific claim **“judge substitutes for a typical annotator within
tolerance”**, on that criterion, configuration and eligible pool. Link the archived
study/report digests, predeclaration and exclusions in the claim's human disposition.
It cannot satisfy a ground-truth accuracy claim, supply missing human evidence,
override a `not supported` or `insufficient evidence` result, or transfer to another
rubric, configuration or population. Keep executable checks and accountable human
acceptance. The existing overall #3315/#4240 reliability/production gate stays
blocked; no production gate may rely on an LLM judge alone. Fixed double annotation
and adjudication remain the existing ground-truth path when that is the claim.

Use `aiwg-eval judge-collect --run-dir <archive> --analyze-only` to analyze the existing
`study.json` without calls or writes (`--format markdown` for prose). For a new
collection, `--study <file>` supplies the frozen initial study. The existing dry-run
plan exposes `evaluator_configurations` so the operator can bind the intended
configuration digest before freezing the substitution protocol. Start with empty
evaluator/vote arrays; collection materializes those declared configurations.
The default frozen pilot remains insufficient and has no substitution protocol.
See `$AIWG_ROOT/tools/eval/README.md` for commands.

REF-3277 (Omar et al., 2026, AltRA-Test, arXiv:2611.26073v1) is described in issue
#4557 as evaluated on 20 datasets spanning text, image, audio and video with 18
model judges; corpus grade A-, MODERATE. This implementation is scoped to the
issue's provided description; paper performance results are not AIWG evidence.
The research caveat supplied by the issue is:

> substitution is relative to the observed pool and doesn't establish ground truth.

These reported study settings do not validate any AIWG judge, guarantee adequate
power for small panels, establish independent errors, or justify reduced human
review. Synthetic fixtures verify computation only.

## MAST failure-mode judges (#4581)

Use the same frozen-study and #4557 substitution paths for the optional MAST
labels on mission failures and worker retry evidence. Freeze vocabulary v1,
annotation unit, trace packet and judge configuration, including prompt and
few-shot-example digests. Use held-out operator-sourced human labels and
predeclare one binary criterion per mode for multi-label traces; preserve
abstentions. Report per-mode Cohen's κ separately from the substitution tool's
exact-agreement test. See `$AIWG_ROOT/docs/addons/aiwg-utils/mast-failure-modes.md`
for the recording contract, procedure and research limits. REF-3263 reports
κ = 0.77 / F1 0.80 for a few-shot o1 judge but κ = 0.58 without those examples;
neither calibrates an AIWG judge. Labels remain advisory until calibrated and
do not gate execution or change recovery behavior in this feature.

## Blank report template

Copy this block once per configuration. Leave measurements blank until observed;
never fill them with example numbers or paper results.

```yaml
status: not_run
report_ref:
evaluator_configuration:
  observed_model_snapshot:
  observed_vendor:
  observed_family:
  prompt_hash:
  rubric_hash:
  tools_and_context_hash:
  evidence_packet_digest:
  decoding_settings:
  acceptance_threshold:
generator_configuration_ref:
held_out_set:
  reference_and_digest:
  ground_truth_reference_and_digest:
  oracle_or_human_adjudication:
  development_split_exclusion:
  blinding_and_initial_answer_commitment:
preregistered_rules:
  task_slices:
  correctness_and_wrong_answer_equivalence:
  abstentions_missing_and_exclusions:
  minimum_sample_sizes:
  acceptance_thresholds:
  uncertainty_method:
paired_counts: # Repeat overall and per slice; no measured numbers supplied.
  slice:
  both_correct:
  generator_wrong_evaluator_correct:
  generator_correct_evaluator_wrong:
  both_wrong:
  same_wrong_answer:
  generator_wrong_evaluator_accepts:
  abstentions_and_missing:
metrics: # Record numerator, denominator, estimate and interval for each.
  evaluator_accuracy:
  evaluator_error_given_generator_error:
  same_wrong_answer_given_both_wrong:
  false_acceptance_given_generator_error:
  confidence_calibration_if_used:
per_item_evidence_ref:
disagreements_and_resolution_refs:
executable_check_refs:
human_acceptance_or_hold_ref:
limitations_and_failed_slices:
recalibration_triggers:
previous_report_and_re_review_refs:
```

## Research grounding and limits

[REF-2922, Correlated Errors in Large Language Models](https://doi.org/10.48550/arXiv.2506.07962)
finds correlated mistakes across vendors and judges accepting shared errors.
It motivates measuring conditional overlap rather than assuming independent errors
from vendor labels.

[REF-2923, Demystifying Multi-Agent Debate](https://doi.org/10.18653/v1/2026.findings-acl.1694)
compares majority voting and debate, and studies diversity of initial answers and
calibrated confidence. Its strongest interventions include trained confidence;
comparisons are not token-matched. The preference above is a review design policy,
not a measured AIWG performance improvement.

[REF-2919, Debating with More Persuasive LLMs](https://doi.org/10.48550/arXiv.2402.06782)
and [REF-2921, AI Debate Aids Assessment of Controversial Claims](https://doi.org/10.52202/085713-5666)
show human judgment benefits under their tested protocols, including same-vendor
advocates. They do not establish independent model errors or reduced human-review
time. REF-2921 uses a selected cohort and sequential phases; its reported review
times do not demonstrate a saving. These results do not certify a new evaluator
configuration or replace accountable acceptance.

REF-3292, HiddenBench, *Systematic Failures in Collective Reasoning under
Distributed Information in Multi-Agent LLMs* (corpus grade A, HIGH;
`section9/research-papers/documentation/references/REF-3292-hiddenbench-collective-reasoning.md`),
reports 30.1% final group accuracy with distributed information versus 80.7%
initial accuracy for an agent with full information, across 650 sessions over
65 tasks per condition; the issue reports that the headline reproduces from the
pinned votes. The design caveat quoted in #4559 is:

> Pooling partially informed agents can be much worse than one fully informed agent, and their agreement isn't evidence of correctness.

This is a design constraint for review and decision aggregation, not a measured
AIWG performance effect or a ban on multi-agent review. Full-information review
remains useful; complete matching packets do not establish independent errors,
correctness, or calibrated reliability. No information-sharing protocol or
model/quorum change is implied.
