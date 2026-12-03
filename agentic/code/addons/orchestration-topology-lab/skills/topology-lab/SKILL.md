---
namespace: aiwg
name: topology-lab
platforms: [all]
description: Compare orchestration topologies on one task family using integrity-gated observations and coordination metrics
---

# Orchestration Topology Lab

Use this skill when deciding whether a task should remain single-agent or use a
bounded topology. Never select a topology from agent count alone.

1. Hold the task family, scoring contract, and integrity state constant.
2. Record observations for `single-agent`, `bounded-parallel`, and
   `planner-worker`.
3. Run `aiwg topology-lab run <fixture.json>`.
4. Review quality, coordination overhead, contradiction rate, synthesis
   failure, delegation precision, cost, and activity-evidence quality.
5. Treat missing activity evidence as `NOT RUN`, never as a zero or a pass.

The result is an experimental recommendation. Production routing remains out of
scope until repeated trusted evaluations justify policy.

@implements #2042

For #2651, prepare the unconfirmed delegation gate offline with
`aiwg topology-lab run --gate-plan "$AIWG_ROOT/agentic/code/addons/orchestration-topology-lab/fixtures/delegation-gate.json" --dry-run`.
This validates the proposed metrics, task families and planning estimates only.
Never treat NOT RUN as pass, confirm thresholds from the dry run, make model
calls, or change delegation defaults. Freeze prompts, acceptance contracts,
prices and supported seeds and confirm thresholds on the issue before a study.
