---
name: artifact-output-policy-guidance
description: Supporting rationale and examples for artifact-output-policy
enforcement: low
activation: on-demand
---

# artifact-output-policy — guidance

Authority: `aiwg show rule artifact-output-policy --body` (kernel). This companion supplies supporting explanation; the complete imperative core is self-contained in that rule.

## Destination example

A review can remain canonical in the AIWG artifact store while an explicitly selected presentation is exported to Claude Design (`claude-code.design`) or a published Claude Artifact (`claude-desktop.artifact`). The export provenance links back to the review; an unavailable destination yields a diagnostic.

Programmatic Claude adapters use `writeClaudeArtifactOutputs` from `src/artifacts/output-policy.ts`: supply the resolved writable artifact root, project policy, explicit destination IDs, a canonical writer returning its persisted path, and a presentation callback returning the actual provider reference. The shared resolver gates the callback, the canonical writer completes first, and successful presentations use the existing JSONL provenance schema. The callback provides the publishing capability; this policy API does not implement a provider publishing transport. Prompt/tool workflows follow the same order and record the same fields.

## Template examples

For a bug report, read the issue skill's "Output template" section and load
`templates/issues/bug-report.md` from aiwg-utils. Preserve "Steps to reproduce"
and "Acceptance criteria" and fill them with observed facts. For an unrelated
section, retain its heading and write "Not applicable: <reason>".

For a PR, load `templates/pull-requests/description.md` from aiwg-utils and record
the exact verification commands and observed pass/fail counts. Issue comments
use the relevant SDLC `templates/issue-comments/` template.

If discovery finds no template for a report, state "No template exists for this
output; using free-form" before writing it. Compose/delivery warnings list missing
required headings without blocking headless workflows; optional headings may be
omitted. These checks detect structure, not whether the content is factual.

## Policy rationale

Provider presentation defaults can change independently of project storage. Keeping the canonical artifact and derived presentation separate preserves durable review history.

For Claude destinations, persist the canonical artifact before invoking the presentation tool. After success, append the canonical path, destination ID, provider reference, selection authority and timestamp to `provenance/artifact-outputs.jsonl` under the resolved artifact root. Never invent a provider reference. `claude-desktop.doc` is not registered, because no separate docs-connector contract exists.

AIWG governs its own prompts, rules, tools and workflow writes. It cannot guarantee suppression of provider behaviour above those surfaces. When enforcement is unavailable, keep the canonical artifact and report the unexpected provider output and this limitation.
