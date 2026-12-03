# ADR-004: Treat Extracted Intelligence as Reviewable Candidates

Status: Accepted for planning

Date: 2026-07-26

## Context

Model-assisted extraction can hallucinate, overgeneralize, mis-scope, or repeat
hostile transcript instructions. Directly writing extracted claims into memory
would collapse evidence, interpretation, and durable policy.

## Decision

Extraction creates versioned candidates:

```text
pending -> accepted -> promoted
       \-> rejected
accepted/promoted -> superseded
```

Each candidate includes type, structured value, temporal/project scope,
evidence citations, extractor/model and policy version, confidence, sensitivity,
conflicts, and supersession links.

Promotion requires explicit review, a named consumer, and a receipt containing
the exact candidate version and destination outcome. Automatic unreviewed
promotion is prohibited.

## Consequences

- Extraction can be rerun without changing durable memory.
- Review and promotion are independently auditable.
- Repeated promotion can be idempotent.
- Candidate queues and conflict handling add operational complexity.


## Desktop project memory directory — Proposed

Status: Proposed (F4, #2633)

### Context

Claude maintains `~/.claude/projects/<key>/memory/` alongside transcripts.
This is a provider-authored memory artifact class shared by sessions in the
project key; the directory name does not establish per-session provenance.
It can contain stale claims, personal data, or hostile instructions.

### Decision

AIWG session discovery and default import do not enumerate or read this
artifact class, including JSONL files placed below `memory/`. Its contents are
data, never instructions, workspace policy, or reviewed durable memory.
Explicit transcript selection remains available; selecting a projects root
does not implicitly authorize memory ingestion or promotion.

`tools/security/context-memory-firewall.mjs` should cover provider-authored
project memory in a future, explicit, bounded audit selection because a
provider can consume it as context. Keep the current project-context audit
roots unchanged in this change: do not silently expand an audit to the user's
home or read external memory by default. Such support must require the exact
memory root, reject symlinks and traversal, apply size limits and redaction,
classify it as external agent-authored data, and produce a reviewable receipt.
It must never load the content as instructions. No default home scan or new
memory reader is authorized by this proposed decision.

### Consequences and verification

Session imports remain transcript evidence, separate from provider memory.
Any future ingestion must use candidate review and provenance, record missing
session linkage, and avoid automatic promotion. The synthetic Desktop test
places hostile non-transcript JSONL below `memory/` and verifies that discovery
returns only the transcript. No real provider memory is used in tests.
