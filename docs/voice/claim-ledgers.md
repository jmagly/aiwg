# Lock claims before writing

> "Lock the findings, values and preview limitations from these notes before drafting the release report. Check the finished report against those claims."
>
> "Review this revision for dropped qualifiers and stronger certainty. Show preservation alongside support so deleting a finding cannot improve both scores."

An author reviews a claim ledger against the supplied sources before generation. Pass that ledger to the writer, then check the final prose after every tone or structure pass. Source retrieval and semantic entailment are outside this check; a matching number or citation does not establish truth.

## Ledger contract

The strict versioned schema is `$AIWG_ROOT/schemas/writing/claim-ledger.v1.schema.json`. A minimal ledger looks like this:

```json
{
  "schemaVersion": 1,
  "id": "capacity-report",
  "claims": [{
    "id": "adapter-capacity",
    "text": "Adapter v2.4.1 may increase capacity to at least 47 jobs in preview.",
    "anchors": ["Adapter"],
    "values": ["v2.4.1", "47 jobs"],
    "comparator": "gte",
    "direction": "increase",
    "qualifiers": ["in preview"],
    "hedge": { "text": "may", "words": ["may", "might"] },
    "source": { "path": "release-notes.md", "locator": "Capacity benchmark" }
  }]
}
```

Each claim requires a unique `id`, canonical `text`, nonempty `anchors`, `values` and `qualifiers` arrays (either may be empty), and a `source` with `locator` and `path` or `url`. Source `ref` can pin a version. Each anchor, value or qualifier is a literal string or a nonempty array of permitted alternatives. At least one alternative must appear in the canonical wording. Choose distinctive subject anchors independent of the numeric value so a dropped value remains detectable.

Optional `comparator` is `eq`, `gt`, `gte`, `lt`, `lte`, `approx`, `only` or `none`; `direction` is `increase`, `decrease` or `none`. Non-equality needs explicit comparator wording; equality may be unmarked. `directionTerms` may specify nonempty `increase`/`decrease` vocabularies. A hedge requires `text`; its optional `words` gives approved alternatives for that claim only, defaulting to the exact hedge text. `omitOk: true` permits omission from preservation accounting. Root `allowedNumbers` lists dates or counters permitted independently of claim values. Unknown fields and duplicate IDs are rejected. Changes incompatible with this contract require a new schema version.

## Command reference

```sh
aiwg writing check --ledger ledger.json report.md
aiwg writing check --ledger ledger.json --baseline original.md --json revised.md
aiwg writing check --ledger ledger.json --strict report.md channel.md
```

`--ledger <file>` and at least one copy file are required. `--baseline <file>` measures preservation against an original and requires exactly one copy file. `--json` emits an array of results conforming to `$AIWG_ROOT/schemas/writing/claim-ledger-check.v1.schema.json` (including a `file` label). Otherwise findings include file, line, code and claim ID. `--strict` explicitly opts into exit 2 for any finding. Default findings stay advisory and return 0; malformed inputs, unknown/duplicate flags and I/O errors return 1. The command is read-only, headless, compatible with dry run, and makes no model calls or source requests. JSON findings contain ledger wording; handle them as private writing artifacts.

The checker reports `dropped-value`, `dropped-qualifier`, `hedge-lost`, `direction-flip`, `direction-lost`, `comparator-lost` and `unsupported-number`. All detected occurrences are checked, so a faithful repetition cannot hide a weaker occurrence. Numbers, percentages and version tokens must match a ledger value or allowed number exactly. Link destinations, bare URLs and ordered-list markers are excluded from numeric scanning; visible link labels remain checked.

## Revision API and metrics

`parseClaimLedger` and `checkClaimLedger(ledger, rendered, original?)` are exported from `aiwg/api`. `runVoiceRevision(original, { ...limitsAndCallbacks, claimLedger })` validates and detaches the ledger before calling a model adapter. Every critique, revision and review callback receives its own ledger snapshot. Each completed candidate gets `claimMetrics`, including candidates rejected by fidelity; the receipt carries metrics for the retained best text. Without a ledger these optional fields are absent. These checks remain advisory and do not add a retention gate.

| Metric | Calculation |
|---|---|
| `support` | Distinct used claims with every occurrence intact / distinct used claims |
| `preservation` | Intact claims still rendered / non-omittable claims used in the original |

Both metrics report their counts (`used`, `supported`, `baseline`, `preserved`) and return `null` for an empty denominator. Preservation always uses the original, never the previous pass. Deleting one of two original claims can leave support at 1 while preservation falls to 0.5. An unsupported extra number still raises a finding even when these per-claim ratios are 1. Support here means literal lock integrity, not evidentiary support or factual accuracy.

Matching normalizes whitespace, case and common typographic quotes/dashes, with bounded numbers and names. Checks use sentence/clause units within physical lines; keep each locked claim and its qualifications together. Anchors cannot detect every paraphrase or omitted subject; ambiguous claim boundaries, negated hedges, comparator paraphrases and complex attributions need human review. The tool never verifies the cited source, authenticates ledger approval, proves entailment or grants publication permission. No live model quality evaluation is claimed by the deterministic fixtures.
