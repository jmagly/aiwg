# Offline topology search readiness (#4592)

**Recommendation: no-go for study execution at this baseline.** No qualifying
existing-flow evaluation set was found. This is a data/execution readiness
decision, not evidence for or against topology optimization. No search,
baseline scoring, random-control generation, or held-out scoring was run.

The frozen protocol is
`$AIWG_ROOT/tools/eval/docs/topology-search-4592-plan.md`, SHA-256
`3a9d222b8ab800a230e774aa483c3d2b8c52bc6af29987e6cc78c70d65685ed7`.
Repository baseline: `f9a080776489268a5afe66fde740c98baa226edb`.
Inspection and engineering verification are separate from study execution.
The worker ground rules prohibit committing; the preregistration is a recorded
worktree digest, not a git commit or independently authenticated timestamp.

## Assets inspected and their limits

| Existing asset | Available evidence | Missing for this study |
| --- | --- | --- |
| SDLC `flow-security-review-cycle.playbook.yaml` | Named capability steps, testing fanout, gate and human signoff | No bound offline task set, deterministic capability replay, or case-level outcome/cost records in `tools/eval` |
| Research `corpus-snapshot.playbook.yaml` | Four capability steps; local corpus CLI smoke assertions | No flow-step executor/replay for edge changes, or bound development/held-out task corpus |
| Nine `tools/eval/datasets/*/*.yaml` cases | Prompt/expected/scoring fields for individual model responses | No shipped flow/step binding or deterministic step replay; the normal runner calls `model.generate` |
| `tools/eval/datasets/composition-pilot.json` | 48 synthetic cases; executable checks; frozen 12/36 split; resource tapes | H2 controls are fixture graphs rather than either shipped flow; no applicable fixed-node baseline binding |
| `aiwg-evals/scenarios/{grounding,distractor,recovery}-test.yaml` | Three generic setup/task/validation scenarios | No case-level execution tapes or evaluator binding to the nominated flows; skill instructions do not supply offline execution |
| Composition policy benchmark | Six synthetic tasks with policy/resource parameters | Synthetic conformance, not an outcome set bound to a shipped flow's steps |
| Orchestration topology lab fixtures | Recorded aggregate quality/cost observations for three topology names | No task inputs, executable outcome oracle or same-step edge intervention replay |
| Skill-retention pilot | Synthetic metadata retrieval and execution controls | Evaluates skill selection, not an existing flow topology |

The closest available instrument is the H2 pilot. Its
`tools/eval/src/pilot-flow.ts` adapter branches on fixture node names (`draft`,
`repair`, `prepare`, `verify`, `publish`), uses response tapes, and charges
fractions of tape resources per node. Its four graphs do not share one
fixed node set: DAG, loop and constrained graph have different step inventories.
The unchanged H2 pilot is useful harness evidence, but renaming its nodes or
assigning new tapes would invent the link this study needs. The existing
`pilot-files.ts` loader also freezes eight H1/H2 arms and their configurations;
those contracts must not be bypassed to run a topology search.

For corpus snapshot, `test/unit/artifacts/corpus-cli.test.ts` asserts metrics,
report rendering, template handling and deltas from a small generated corpus.
Its flow filename assertion is metadata: it does not execute alternative
FlowPlaybook edges. The corpus-specific check in
`test/unit/workflow/workflow-schema-validation.test.ts` validates schemas and
capability references. These are useful deterministic tests, but neither is a
topology intervention evaluation set. Their assertions were inspected, not run
as study observations.

## Exactly what is needed to proceed

1. An existing-flow case manifest binding input snapshots, independent expected
   outcomes and executable scorer references to a specific shipped playbook
   revision and its complete fixed step set. For this protocol it needs at least
   20 independent case groups per flow, with related variants grouped together.
2. Offline deterministic implementations or recorded step responses that remain
   valid under the declared edge interventions. They must model predecessor
   inputs, verifier decisions, fanout/synthesis, failures, and any human gate
   explicitly; a constant final answer or graph-dependent invented label is
   insufficient. Preserve safety and data dependencies.
3. Case/step resource evidence (or actual local execution measurements) so failed
   and partial runs and optimization effort can be charged comparably. Existing
   H2 tape fractions cannot be claimed as costs of the nominated flows.
4. Frozen input/check/flow digests, case-group identities and development/held-out
   membership before execution. The plan already fixes the split rule, search
   caps, seeds, random-control matching and decision criterion; it cannot supply
   missing task evidence.

Do not manufacture these assets within this study to obtain apparent results.
An operator/maintainer must first identify or provide the bound evaluation
material; then commit the registration before any
study execution. If the data or protocol changes, preregister a new revision.

## Disposition

| Acceptance criterion | Status |
| --- | --- |
| Preregistered plan | Partial: nominees, eligibility gate, conditional set/split, budget, search and random control frozen; no eligible set or git commit |
| Offline results with costs against both controls | Deferred: eligibility failed; results and costs are NOT RUN |
| Report and evidence-based recommendation | Partial: readiness no-go and source evidence above; no effectiveness conclusion |
| Deterministic harness tests | Deferred: no study harness added under the stop condition |
| Eval documentation | Met: plan and readiness disposition under existing eval ownership, linked from its README |

Model calls, model processes, HTTP requests and paid spend for this study: zero.
Performance, inference-token observations, optimization costs and paired gains:
**NOT RUN**, rather than measured zero. There is no new harness to test and no
runtime, flow, schema, corpus-registration, plugin or package-budget change.
Engineering check commands, counts and limitations are recorded in the worker
report. Full model-backed or production claims remain unsupported; see
`$AIWG_ROOT/docs/contracts/eval-pilot.v1.md` and
`$AIWG_ROOT/docs/addons/composition-engine/composition-evaluation.md`.
