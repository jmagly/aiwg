# Review the structure of a draft

> "Check this draft for nested clauses, missing signposts, disconnected paragraphs,
> and an answer that arrives late. Keep the facts and qualifiers; explain each suggestion."

Ask the ai-pattern-detection skill for advisory structure review. Keep deliberate
choices with a reason. These English-language heuristics suggest places to read
again; they do not measure comprehension or identify authorship. Simplifying a
sentence means preserving its meaning, conditions and uncertainty, not merely
shortening it. No readability formula, grade level or readability gate is used.

## What the warnings mean

| Warning | Documented heuristic | False positives and limits |
|---|---|---|
| `deep-nesting` | A sentence has at least 25 words and at least three markers: that, which, who, whom, whose, because, although, though, whereas, unless, whether, if, while, when, where, until. Marker count approximates clause load; it is not a parse-tree depth. | Parallel conditions and necessary legal or technical qualifications can match without deep nesting. Inspect the dependencies before splitting. |
| `long-unsigned` | More than 600 prose words, no Markdown heading, fewer than three numbered list items, and no preview anywhere in the prose. Previews include two–ten or numeric things/steps/points/reasons/changes/decisions/ways/rules/parts/options/checks/fixes, “step 1”, “in this post/piece/article/guide”, “the key points/changes”, or both “first” and “second”. | Essays and letters can work without headings. A passing mention of “three changes” can suppress the warning without being a useful preview. |
| `paragraph-link-gap` | With at least three paragraphs of 20 or more prose words, compare adjacent paragraphs that each reach that threshold. No shared content-word stem (first five letters, case-insensitive, at least four characters, numeric-leading tokens and common stop words removed) and no opening connective or back-reference produces a warning. A heading resets comparison. | Synonyms, implicit logical links and separate posts concatenated in one file can look disconnected. Shared vocabulary does not prove coherence; unrelated words with the same prefix can hide gaps. |
| `answer-not-front-loaded` | With at least three substantial paragraphs including the opening, find content-word stems appearing in at least two later paragraphs. If at least three recur and none appears in the first paragraph, flag the opening with **low confidence**. | Recurring topics are only a proxy for the main claim. Narrative openings and paraphrased answers can match; repeated boilerplate can distort the proxy. The check cannot identify a semantic main claim. |

Paragraph links recognize opening connectives and back-references such as
however, but, so, then, because, therefore, first, finally, for example, in practice,
this, that, it and they. The complete list lives in `src/writing/structure-warnings.ts`.
Sentence boundaries use the existing prose tokenizer, including its common
abbreviation and version handling; it cannot parse every sentence correctly.
Markdown ATX and Setext headings and three numbered items count as signposts.
Bulleted inventories alone are not numbered key points. Code, quotations, front
matter, comments, tables, inventories and explicit non-prose contexts are excluded
from prose checks and word counts. Heading text is a signpost, not analyzed prose.

These thresholds adapt the voice-quality structure prototype's watch-tier
behavior. REF-6225 motivates inspecting clause load; REF-6661 and REF-6670 motivate
signposts; REF-6621, REF-6622 and REF-6640 motivate explicit paragraph relationships.
The answer-first proxy is an additional low-confidence heuristic. These references
motivate review, not validated thresholds or a readability formula. Reader
comprehension testing remains outside this feature.

## CLI and API reference

```bash
aiwg writing --structure draft.md
aiwg writing --structure --json drafts/
aiwg writing --cross --structure --json campaign/
```

`--structure` opts into these four warnings and retains ordinary contextual
findings. Pass one or more files or directories; directories supply Markdown
files recursively. `--json` returns the existing per-document contextual report;
otherwise output includes filename, line, column, tier and suggested action.
`--cross` additionally compares the supplied campaign. Existing campaign limits
and input-error behavior apply. Structure-only review is deterministic and makes
no model calls. Cross review retains its existing optional judgment behavior.
Reports do not write files, including in headless or dry-run use.

All four warnings have `authority: "advisory"` and `tier: "watch"`. The answer-first
warning also has `confidence.level: "low"`; heuristic confidence is uncalibrated.
Warnings return CLI exit code 0; invalid input returns 1. There is no `--fail-on`
target for these warnings. They never affect legacy numeric validation scores.

```js
const result = diagnoseWriting(content, { structure: true });
const batch = diagnoseWritingBatch(documents, { cross: true, structure: true });
```

`WritingValidationEngine.diagnose` accepts the same option. Structure review is
off by default to preserve existing consumers. Disabled rule overrides and
content-hash/span exceptions apply. Overrides cannot promote structure warnings
to author requirements. `publicationGate` remains false. Individual exchanged
structure diagnostics follow `schemas/writing/structure-warning.v1.schema.json`;
source locations are UTF-16 offsets into the original text.
