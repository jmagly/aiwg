# Voice child implementation and evidence index

“Show the implementation and checks behind each voice child, including unresolved
human evaluation and failed or limited consumer slices.”

This index is an implementation map, not a completion certificate. All listed tests
are deterministic engineering evidence. The shipped [rollout matrix](rollout.md)
keeps every slice opt-in or limited. No human study, measured live cost/latency or
five-channel live pilot is recorded for this release. See the [qualification gates](https://github.com/jmagly/aiwg/blob/main/docs/voice/qualification.md).

| Issue | Behavior | Implementation | Deterministic evidence |
| --- | --- | --- | --- |
| #2293 | Evidence and ownership | [evidence-ledger.v1.json](https://github.com/jmagly/aiwg/blob/main/agentic/code/addons/voice-framework/docs/natural-voice/evidence-ledger.v1.json) | [evidence-ledger.test.ts](https://github.com/jmagly/aiwg/blob/main/test/unit/voice/evidence-ledger.test.ts) |
| #2294 | Approved writer sidecars | [writer-profile.ts](https://github.com/jmagly/aiwg/blob/main/src/writing/writer-profile.ts) | [writer-profile-store.test.ts](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/writer-profile-store.test.ts) |
| #2295 | Exemplar exclusion and budgets | [exemplar-selection.ts](https://github.com/jmagly/aiwg/blob/main/src/writing/exemplar-selection.ts) | [exemplar-selection.test.ts](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/exemplar-selection.test.ts) |
| #2296 | Grounded briefs and permissions | [writing-brief.ts](https://github.com/jmagly/aiwg/blob/main/src/writing/writing-brief.ts) | [writing-brief.test.ts](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/writing-brief.test.ts) |
| #2297 | Contextual diagnostics | [contextual-diagnostics.ts](https://github.com/jmagly/aiwg/blob/main/src/writing/contextual-diagnostics.ts) | [contextual-diagnostics-evaluation.test.ts](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/contextual-diagnostics-evaluation.test.ts) |
| #2298 | Final prose fidelity | [fidelity.ts](https://github.com/jmagly/aiwg/blob/main/src/writing/fidelity.ts) | [fidelity.test.ts](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/fidelity.test.ts) |
| #2299 | Bounded revision and acceptance | [voice-revision.ts](https://github.com/jmagly/aiwg/blob/main/src/writing/voice-revision.ts) | [voice-revision.test.ts](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/voice-revision.test.ts) |
| #2300 | Consumer boundary and scoped MCP resources | [writing-consumer.ts](https://github.com/jmagly/aiwg/blob/main/src/writing/writing-consumer.ts) | [writing-consumer.test.ts](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/writing-consumer.test.ts) |
| #2301 | Five channels and consumer coverage | [writing-channels.ts](https://github.com/jmagly/aiwg/blob/main/src/writing/writing-channels.ts) | [channel-consumers.test.ts](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/channel-consumers.test.ts) |
| #2302 | Independent evaluation and calibration | [voice-evaluation-report.ts](https://github.com/jmagly/aiwg/blob/main/src/writing/voice-evaluation-report.ts) | [voice-evaluation-report.test.ts](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/voice-evaluation-report.test.ts) |
| #2303 | Receipts and managed migration rollback | [writer-migration.ts](https://github.com/jmagly/aiwg/blob/main/src/writing/writer-migration.ts) | [writer-migration.test.ts](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/writer-migration.test.ts) |
| #4871 | Holdout reservations and format mapping | [writer-voice-mapping.ts](https://github.com/jmagly/aiwg/blob/main/src/writing/writer-voice-mapping.ts) | [writer-holdouts-mapping.test.ts](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/writer-holdouts-mapping.test.ts) |
| #4872 | Campaign sameness and arcs | [batch-sameness.ts](https://github.com/jmagly/aiwg/blob/main/src/writing/batch-sameness.ts) | [batch-sameness.test.ts](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/batch-sameness.test.ts) |
| #4873 | Claim locks and preservation | [claim-ledger.ts](https://github.com/jmagly/aiwg/blob/main/src/writing/claim-ledger.ts) | [claim-ledger.test.ts](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/claim-ledger.test.ts) |
| #4874 | Evidence-based advisory writing advice | [common-ai-tells.md](https://github.com/jmagly/aiwg/blob/main/agentic/code/addons/writing-quality/patterns/common-ai-tells.md) | [frequency-audit-guidance.test.ts](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/frequency-audit-guidance.test.ts) |
| #4875 | Advisory structure warnings | [structure-warnings.ts](https://github.com/jmagly/aiwg/blob/main/src/writing/structure-warnings.ts) | [structure-warnings.test.ts](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/structure-warnings.test.ts) |

Additional #2304 evidence: [freshness tests](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/voice-evaluation-freshness.test.ts),
[rollback and matrix tests](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/voice-rollout.test.ts), and the executable
[packaged smoke recipe](https://github.com/jmagly/aiwg/blob/main/agentic/code/addons/voice-framework/examples/offline-smoke.mjs).

#2300 also owns [MCP resources](https://github.com/jmagly/aiwg/blob/main/src/mcp/tools/writer-profiles.mjs); #2301 owns the
[consumer inventory](consumer-coverage.md). #2303 receipt provenance is implemented in
[writing-receipt.ts](https://github.com/jmagly/aiwg/blob/main/src/writing/writing-receipt.ts) and checked by
[receipt tests](https://github.com/jmagly/aiwg/blob/main/test/unit/writing/writing-receipt.test.ts). #4871 reservations are enforced in
[writer-holdouts.ts](https://github.com/jmagly/aiwg/blob/main/src/writing/writer-holdouts.ts).

Fidelity suites establish bounded literal and permission guards, not source entailment.
Evaluation fixtures cannot establish human participation or quality. Calibration
disagreements, failures, missing ratings and sparse author/channel/model slices must
remain visible in actual run records. Do not infer whole-system completion from
profile registry tests, a complete design receipt, or schema-valid qualification links.
