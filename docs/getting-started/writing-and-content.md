# Writing and Content

> **First time using AIWG?** Begin with [Install, Connect, and Verify](install-connect-verify.md). This guide assumes
AIWG is connected to the target project and your provider session can read the deployed context.

Start with the reader’s task and the facts you want to communicate. Use a voice profile to express them consistently.

AIWG's voice framework lets you define or select a writing style, then apply it consistently across everything the AI generates: documentation, blog posts, proposals, READMEs, emails, technical explainers, whatever.

---

## Quickest path

Open your AI tool in the connected project and ask for one concrete writing
result:

```
Write a README for this project in a clear, direct, technical tone
```

```
Review this section for visible actors and claim–evidence links. Preserve precise terminology.
```

```
Write a blog post about what we built. Keep it conversational and specific — no generic hype.
```

Success means the draft preserves the facts, names the voice or guidance used,
and gives you a short review note for anything that needs human judgment.

If you intentionally run a targeted deployment instead of the complete setup
path, `aiwg use writing` remains the manual command for the writing and voice
tools.

---

## Built-in voice profiles

AIWG ships four ready-to-use voices:

| Profile | When to use it |
|---|---|
| `technical-authority` | Documentation, API references, architecture explainers |
| `friendly-explainer` | Tutorials, onboarding, "how this works" guides |
| `executive-brief` | Stakeholder updates, proposals, board-ready summaries |
| `casual-conversational` | Blog posts, team updates, social content |

Apply one in a session:

```
Use the technical-authority voice for everything in this session
```

Or specify it per request:

```
Rewrite this in the executive-brief style
```

---

## Creating your own voice profile

If the built-in profiles don't match your brand or personal style, create a custom one.

**Option 1 — From a sample of your existing writing:**

```
/voice-create
```

Paste or link 3–5 samples of writing you like. AIWG analyzes them and generates a voice profile that captures the patterns.

**Option 2 — Describe it:**

```
Create a voice profile for our company blog: direct, slightly opinionated, no jargon,
short sentences, occasional dry humor. Technical audience but not academics.
```

The profile gets saved in `agentic/code/addons/voice-framework/voices/` and is available in future sessions.

---

## Checking structure without losing meaning

> "Review this draft for nested clauses, missing signposts, disconnected
> paragraphs and a delayed answer. Preserve all facts and qualifications."

The structure review gives advisory suggestions, with an explicit low-confidence
label for answer placement. See [structure warnings](../voice/structure-warnings.md)
for examples, false positives and the `aiwg writing --structure` reference.
There is no readability-formula score or publication gate.

## Checking your content

After writing, run the validation:

```
/writing-validator path/to/content.md
```

This reviews phrase patterns and structure as editing aids. Keep precise passive
constructions, necessary uncertainty, quotations and technical terms when useful.
Punctuation alone never triggers a rule. Detectors and humanizers do not measure
writing quality (REF-6300, REF-6313, REF-6334, REF-6338).

For vocabulary review, ask:

> “Compare recurring words in these drafts with accepted writing in the same
> genre. Show the frequencies and retain words that name the subject precisely.”

The shared frequency audit was reviewed 2026-12-08; next quarterly review is
2027-03-08. Published marker lists decay (REF-6112), vocabulary shifts need a
genre baseline (REF-6100, REF-6101), and punctuation habits change across models
(REF-6309, REF-6311). The bundled list supplies candidate clusters; it does not
claim a measured corpus comparison. At refresh, record sample provenance and
normalized rates, retire stale candidates and update dates and fixtures.
Lexical findings stay advisory, `check` at most (`watch` for spectral-only hits),
and never become a default fail-on target. Keep actors visible and link claims
to supplied evidence (REF-6312, REF-6127); never insert typos or staged banter.
See the [shared audit procedure and retained patterns](../../agentic/code/addons/writing-quality/patterns/common-ai-tells.md)
and [research references](../../agentic/code/addons/writing-quality/skills/ai-pattern-detection/references/evidence.md).

CLI reference for reviewing one campaign, without changing files:

```bash
aiwg writing --cross --json campaign/
```

Omit `--json` for a readable report. Lexical findings leave this command’s exit
status successful. Existing contextual single-word prompts remain advisory for
compatibility; a match does not establish authorship.

The numeric `score`, `authenticityScore` and `aiPatternScore` fields are deprecated legacy heuristics, not evidence or probabilities of human authorship. The CLI retains threshold options and exit codes for compatibility; those are legacy diagnostics, not publication gates. Review the findings and retain useful wording rather than aim for zero highlights.

---

## Comparing a batch

> "Compare these drafts for repeated openings and vocabulary. Keep the shared fix notice, and tell me whether all the narratives follow the same arc."

Ask your assistant to review one campaign at a time. The length-controlled
sameness report compares equal prose prefixes across document pairs and stays
advisory. Place `<!-- voice:allow-repeat -->` on its own line before a required
shared prose line; one distinct line is exempt per campaign, and extra declared
lines are reported.

For direct CLI use, run `aiwg writing --cross campaign/`; add `--json` for
structured results and `--arcs` for opt-in English heuristic narrative tags and
a dominant-arc review flag. These signals never gate publication. See
[writing workflows](../addons/voice-framework/writing-workflows.md) for sampling,
thresholds, the JSON schema and limitations.

---

## Rewriting existing content

If you have content that already sounds too "AI":

```
Rewrite this to sound more human. Keep all the information, change the delivery.
```

```
This reads like a template. Make it specific and concrete.
```

```
Strip the filler words and get to the point.
```

Or run the voice-apply skill across a whole file:

```
/voice-apply path/to/document.md --profile technical-authority
```

---

## Common writing tasks

**Documentation:**
```
Write API documentation for this function in technical-authority voice
```

```
Create a troubleshooting guide for the most common errors in this system
```

**Blog and thought leadership:**
```
Write a blog post about why we made this technical decision, written as a practitioner
talking to other practitioners
```

**Proposals and briefs:**
```
Summarize this project for an executive audience in two paragraphs
```

```
Write a proposal for adding authentication to this service — explain the problem,
options we considered, and what we recommend
```

**Team communication:**
```
Write a release announcement for this feature — internal team, casual tone
```

---

## Working across sessions

Voice profiles persist — you don't need to re-specify them. Once you've run `/voice-create` or selected a profile, it's available by name in any session:

```
Use the "company-blog" voice for this
```

See the [Voice Framework guide](../soul-md-guide.md) for advanced usage.
