# Structural pattern review checklist

This legacy filename is retained for callers. These are editing guidelines,
not authorship detection. Review the [shared structural rules](../patterns/common-ai-tells.md)
for context, exceptions and full fixes. A tier sets review priority, not a ban
on individual words or a publication gate. Author requirements remain explicit.

Reviewed 2026-12-08. Next quarterly review: 2027-03-08.

## Review patterns

| Pattern | Tier | Example | Fix | Evidence |
|---------|------|---------|-----|----------|
| Negate-then-assert | cut | “It isn't about speed. It's about trust.” | State the supported claim directly; retain factual corrections. Narrow negated assertions use check in the scanner. | house style; REF-6312 |
| Mirrored pairs | cut | “The demo is simple. The deployment is complex.” | Explain the deployment requirements that create the difference. | house style; REF-6312 |
| Moral endings | cut | “The lesson is simple: always test the edges.” | End with the specific result, action or unresolved constraint. | house style; REF-6312 |
| Labelled significance | cut | “Why this matters: retries have a limit.” | Connect the limit to the outcome the reader needs to understand. | house style; REF-6312 |
| Asserted importance openings | check | “Reliable backups are essential today.” | Begin with the actual task and show its supported consequence. | house style; REF-6312 |
| Definition openings | watch | “A backup is a copy of stored data.” | Open with the reader's task; retain definitions where readers need them. | house style; REF-6312 |
| Effect triads | watch | “Faster, easier, and better.” | Name supported effects; retain real enumerations of any length. | house style; REF-6312 |
| Summary closers | check | “In summary, this improves the workflow.” | End at the last useful fact; keep summaries that aid navigation. | house style; REF-6312 |
| Colon reveals | watch | “It had one hidden weakness: nobody owned the queue.” | Explain the cause and consequence in a direct sentence. | house style; REF-6312 |
| Fragment runs | check | “One queue. Two workers. No owner. Nothing moved.” | Join related facts so their causal relationship is clear. | house style; REF-6312 |
| Faux-casual quips | check | “Yeah, that happened. Classic. You're welcome.” | Describe the event in the author's voice without manufactured banter. | house style; REF-6312 |
| Throat-clearing | cut | “Here's the thing. Let's dive in.” | Start with the information the reader came for. | house style; REF-6312 |
| Engagement bait | cut | “Thoughts? Agree? Comment below.” | Ask a concrete answerable question or finish with useful information. | house style; REF-6312 |

## Campaign checks

Evidence: house style; REF-6112.

Do not copy a thesis line across channels. Rotate release-post openers and closers.
Never reuse a joke or line in a later post. Do not use a signature move as a lede formula.
Compare earlier posts as well as the current release. Preserve required notices,
commands and literal names. Use `aiwg writing --cross` for supplied campaign
files; semantic reuse and jokes still require an editor's judgment.

## Substance check

Evidence: REF-6312, REF-6127. Prefer visible actors and claim–evidence links.

Articles and how-tos require a usable configuration, command, prompt, script or
result tied to the central claim. Explain its use or significance. Never invent
facts, metrics or personal experience to satisfy this requirement. Report missing
source material as an editorial gap.

## Lexical review

Use the existing [dated frequency audit](../skills/ai-pattern-detection/references/current-patterns.json).
Reviewed 2026-12-08; next quarterly review 2027-03-08. Compare current drafts with
a same-genre baseline of accepted writing, record normalized rates and sample
provenance, retire stale entries, and update dates, fixtures and runtime copies.
The scanner supplies candidate clusters, not measured corpus enrichment.
REF-6100 and REF-6101 motivate measuring vocabulary shifts; REF-6112 explains
why published lists decay. See the shared rules for the quarterly procedure.
Lexical hits are advisory, `check` at most (`watch` for spectral-only clusters),
and never a default fail-on target. Never replace this audit with a word ban.

## False positives and review outcome

Evidence: REF-6309, REF-6311. Punctuation-only rules are absent at every tier.
Detectors and humanizers are not quality tools (REF-6300, REF-6313, REF-6334,
REF-6338). Source details: [evidence notes](../skills/ai-pattern-detection/references/evidence.md).

Em dashes, colons, semicolons, passive voice, plain transitions and real lists
are not patterns on their own. Headings, front matter, alt text, code,
quotations, technical terms, inventories and necessary uncertainty remain valid.
Factual technical negations and short generic statements need contextual review.
Record intentional exceptions with reasons. Preserve facts and evidence strength;
never manufacture errors, casualness or opinions to satisfy a voice preference.

The scanner covers a subset of these rules. Broad effect triads, opening quality,
faux-casual quips, substantive content and semantic campaign reuse need editorial
review. No findings and legacy numeric grades do not certify writing quality.
