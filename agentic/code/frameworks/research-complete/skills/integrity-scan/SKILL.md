---
namespace: aiwg
platforms: [all]
name: integrity-scan
description: Triage research-corpus artifacts for LLM residue, placeholder/template markers, unresolved citation markers, non-final experiment language, and submission risks. Per-REF scoring → pass / review / quarantine. Conservative — flags for human review, does not decide misconduct. Runs via `aiwg corpus integrity-scan`.
commandHint:
  argumentHint: "[--ref REF-XXX] [--details] [--json] [--quarantine] [--fail-on review|quarantine] [--out PATH]"
  allowedTools: Read, Bash, Write
  model: haiku
  category: research-validation
  modelRole: efficiency
  modelTier: economy
---

# Integrity / Submission-Risk Scan

Scan corpus text artifacts for signals that an item needs human review before
induction, scoring, or synthesis: visible assistant meta-comments, placeholder
or template residue, unresolved `[citation needed]` markers, "results are
simulated/illustrative" language, and submission-readiness flags.

This is a **conservative triage** tool. It does not decide misconduct — it
raises a per-REF recommendation (`pass` / `review` / `quarantine`) so a human
can confirm whether a flagged line is source-authored text, OCR noise, or
generated-note residue.

## How to run

```bash
# Scan the corpus (documentation/references + citations + radar), report only
aiwg corpus integrity-scan

# Limit to one REF
aiwg corpus integrity-scan --ref REF-888

# List every finding, including review-level REFs: path:line, category, severity, match, excerpt
aiwg corpus integrity-scan --ref REF-888 --details

# Full ScanResult (findings + summary) for headless tooling
aiwg corpus integrity-scan --ref REF-888 --json
aiwg corpus integrity-scan --json --out reports/integrity-scan.json

# Write per-REF quarantine reports for quarantine-recommended REFs
aiwg corpus integrity-scan --quarantine    # → .aiwg/research/quarantine/REF-*-llm-artifact-scan.md

# CI gate: exit non-zero if any REF reaches the threshold
aiwg corpus integrity-scan --fail-on quarantine
aiwg corpus integrity-scan --fail-on review     # stricter (review OR quarantine fails)

# Save the summary table
aiwg corpus integrity-scan --out reports/integrity-scan.txt
```

`--quarantine` writes reports; it never moves or edits source files.
The default output remains the summary table. `--out` saves the selected output,
so use `--details --out reports/integrity-scan.txt` to save all findings.
`--json` takes precedence over `--details` and suppresses quarantine progress
messages so stdout remains parseable. `--fail-on` still exits non-zero after
emitting the selected output when its threshold is reached.

## Findings JSON

`--json` emits `{ "findings": [...], "summary": { ... } }`. Each finding has
`ref`, `path`, `line` (1-based), `category`, `severity`, `weight`, `description`,
`match` (the triggering text), and `excerpt`. Read errors use line `0` and an
empty `match`. Excerpts are at most 220 characters and center on the match on
long lines. Summary keys and scoring are unchanged; `--details` shows the same
path, line, category, severity, matched text, and centered excerpt. Quarantine reports
include both the match and excerpt.

Submission risk uses the primary REF's type fields or Document Profile type
row, excluding titles, headings and citation/radar sidecars. Placeholder labels
in data tables are inferred from numeric rows or repeated short categories;
whole-cell field/value placeholders and missing measurements remain flagged.
Experiment risk ignores grade/rating fields and negated claims. Template files
(`TEMPLATE-*`), quoted/backticked source text and historical citation volumes
are excluded from template residue. `TBD` is case-sensitive; `REF-XXX` needs a
list or field context. Prose DOI placeholders remain flagged.

## Scoring

| Category | Severity | Weight |
|----------|----------|--------|
| `placeholder-data` ("replace with actual …") | critical | 40 |
| `llm-meta-comment` ("as an AI language model", "would you like me to") | critical | 35 |
| `placeholder-data` ("placeholder", "sample data", "illustrative only") | high | 25 |
| `template-residue` (`[todo]`, `TBD`, `xxx`) | high | 25 |
| `citation-risk` (`[citation needed]`) | high | 25 |
| `experiment-risk` ("results are simulated/mock/not final") | high | 25 |
| `submission-risk` ("position paper", "literature review") | low | 5 |
| `ai-disclosure` ("AI-generated", "LLM-generated") | low | 2 |

Per-REF score is summed (capped at 100). Recommendation:

- **quarantine** — any critical finding, OR score ≥ 50 with a high-severity hit.
- **review** — score ≥ 20, OR any high-severity finding.
- **pass** — otherwise.

## Customizing the pattern catalog

The catalog is data-driven (epic #1496 principle #3). Override the built-in
defaults per-corpus with `documentation/integrity-patterns.yaml`:

```yaml
- category: lab-internal-marker
  severity: high
  weight: 25
  regex: "\\bINTERNAL DRAFT\\b"
  description: Internal-draft marker that must not ship
```

When the file is present it **replaces** the default catalog (so include the
defaults you still want). `regex` is compiled case-insensitive.

## Reconciliation with the quality skills

- **`integrity-scan`** is a *pre-induction residue/risk triage* — "is this
  artifact safe to ingest?"
- **`research-quality-audit`** / **`research-quality`** assess *GRADE evidence
  quality* — "how strong is this source?"

They answer different questions and compose: run `integrity-scan` first to
quarantine residue-laden artifacts, then run the quality skills on what passes.

## Triggers

- "scan the corpus for LLM residue"
- "find placeholder / fabricated data"
- "submission-risk scan"
- "quarantine suspect papers"
- "integrity scan"

## Notes

- TS-native (`src/artifacts/corpus-tools/integrity-scan.ts`) — port of section9
  `llm_artifact_scan.py`. Scans text artifacts (`.md/.txt/.tex/.bib/.yaml/.html`).
- The built-in `ai-disclosure` pattern detects explicit generated-content
  phrases at low severity (weight 2). Bare model/tool names and "large language
  model" are excluded everywhere, including attribution fields, history actors,
  studied models and citations. Explicit generated-content phrases still count
  in metadata, tables and prose; assistant meta-comments remain critical.
