# Orchestration Topology Lab

Evidence status: design intent; local experimental evidence only.

This experimental addon compares orchestration shapes from recorded, trusted
evaluation observations. It does not route production work and never recommends
fan-out from agent count alone.

```bash
aiwg use orchestration-topology-lab
aiwg topology-lab run agentic/code/addons/orchestration-topology-lab/fixtures/research-synthesis.json
```

Every fixture represents one task family evaluated under `single-agent`,
`bounded-parallel`, and `planner-worker`. Reports include coordination overhead,
contradiction and synthesis-failure rates, delegation precision when measurable,
budget conservation, accepted/rejected outcome profiles, cost, quality, and
activity-evidence status. Missing evidence is emitted as `NOT RUN` with a reason.

The included fixtures cover both research synthesis and code review. Outcome
profiles are deliberately descriptive; they do not enable automatic routing.

The addon depends on the integrity and provenance controls delivered by #2037
and #2039. Its recommendations are local experimental evidence, not automatic
fleet or production routing policy.

The exported `summarizeEvaluationRuns()` primitive is also the shared metric
surface for the composition-engine benchmark. This keeps sample count, success,
failure, quality, latency, cost, and success-conditioned aggregation consistent
across topology and composition-policy comparisons.

## Delegation promotion gate (offline definition)

```bash
aiwg topology-lab run --gate-plan "$AIWG_ROOT/agentic/code/addons/orchestration-topology-lab/fixtures/delegation-gate.json" --dry-run --format markdown
```

This preregisters #2651's two task families, advisory flagship/premium controls,
cost-effective/balanced experimental arms, repeat/seeding contract, proposed
thresholds, and illustrative run/cost estimates. It makes zero model calls and
emits NOT RUN for every threshold. Thresholds require issue confirmation and
prompt/acceptance digests require freezing before any live study. No default is
changed. See `$AIWG_ROOT/docs/models/orchestration-worker-selection.md` for the
telemetry inventory, measurement definitions and promotion prerequisites.
