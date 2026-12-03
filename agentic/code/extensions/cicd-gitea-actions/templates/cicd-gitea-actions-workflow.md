---
name: cicd-gitea-actions-workflow
title: Gitea Actions CI workflow renderer
description: Agent-interpreted CIPipeline rendering recipe with protected rollout jobs for gitea-actions.
outputKind: ci-provider-workflow
aliases:
  - cicd-gitea-actions
  - render gitea actions pipeline
---

# Gitea Actions rendering recipe

Read [the binding and adapter contract](../README.md) first. Recipe revision: 1.3.0 (additive CIPipeline v1).
Apply `cicd-gitea-actions-safety` and the existing rules by name:
`ci-action-pinning`, `dev-pipeline-safety`, `dev-secret-hygiene`,
`dev-idempotent-builds`, `dev-ci-self-contained`.
Bracketed values are agent substitutions, not a template language or CLI.
Copy only triggers requested by the source. Emit optional cache/upload steps
only with reviewed paths, retention and runtime/lock bindings; no secret artifacts.
The pin manifest beside this template is authoritative; update pins, comments and
manifest together. The following fragments combine into one workflow mapping.

```yaml
name: "[pipeline.metadata.name]"
on:
  push:
    branches: ["[trigger.branches]"]
    paths: ["[trigger.paths]"]
  pull_request:
    branches: ["[trigger.branches]"]
  schedule:
    - cron: "[trigger.cron]"
  workflow_dispatch: {}
jobs:
  # Repeat for each exact source job id; optional native matrix below.
  ci-source-job:
    runs-on: ["[reviewed runner labels]"]
    # Omit needs when empty; expand stage dependencies to terminal jobs.
    needs: ["[job dependencies and applicable gate jobs]"]
    steps:
      - uses: https://github.com/actions/checkout@34e114876b0b11c390a56381ad16ebd13914f8d5 # v4.3.1
        with:
          persist-credentials: false
      - uses: https://github.com/actions/cache@704facf57e6136b1bc63b828d79edcd491f0ee84 # v3.3.2
        with:
          path: .ci-cache
          key: ${{ runner.os }}-[trust-pool]-[runtime]-${{ hashFiles('package-lock.json') }}
      - name: Invoke reviewed capability implementation
        env:
          CI_CAPABILITY: "[job.capability]"
          CI_INPUTS: '[job.inputs JSON]'
          CI_RETRY: '[job.retry JSON or max_attempts=1]'
          CI_BINDINGS: ci/bindings.json
        run: node ci/capability.mjs
      - uses: https://github.com/actions/upload-artifact@c24449f33cd45d4826c6702db7e49f7cdb9b551d # v3.2.1-node20
        with:
          name: "[pipeline-job-revision]"
          path: ci-evidence/
          retention-days: 7
          if-no-files-found: error
  ci-stage-gate-1:
    runs-on: ["[isolated validation runner labels]"]
    needs: ["[all terminal jobs of gate.after stage]"]
    steps:
      - uses: https://github.com/actions/checkout@34e114876b0b11c390a56381ad16ebd13914f8d5 # v4.3.1
        with:
          persist-credentials: false
      - env:
          CI_GATE: '[pack, after, parameters JSON]'
          CI_BINDINGS: ci/bindings.json
        run: node ci/gate.mjs
  ci-stage-rollout:
    if: ${{ github.event_name != 'pull_request' && (github.ref == 'refs/heads/main' || startsWith(github.ref, 'refs/heads/release/')) }}
    runs-on: ["[privileged runner labels]"]
    needs: ["[stage base jobs and all applicable gate jobs]"]
    steps:
      - uses: https://github.com/actions/checkout@34e114876b0b11c390a56381ad16ebd13914f8d5 # v4.3.1
        with:
          persist-credentials: false
      - name: Verify protected environment approval
        env:
          CI_ENVIRONMENT: "[CIEnvironment.metadata.name]"
          CI_PROTECTION: '[CIEnvironment.spec.protection JSON]'
          CI_BINDINGS: ci/bindings.json
        run: node ci/approval.mjs
      - name: Evaluate rollout entry gates
        env:
          CI_GATE: '[rollout.gates entry JSON; repeat per gate]'
          CI_BINDINGS: ci/bindings.json
        run: node ci/gate.mjs
      - name: Execute gated rollout and verified rollback on failure
        env:
          CI_ENVIRONMENT: "[CIEnvironment.metadata.name]"
          CI_CAPABILITY: "[progressive-rollout for flag; ci-deploy-handoff otherwise]"
          CI_ROLLOUT: '[entire stage.rollout JSON, including steps/gates/rollback]'
          CI_BINDINGS: ci/bindings.json
          CI_TOKEN: ${{ secrets.CI_TOKEN }}
        run: node ci/rollout.mjs
```

Resolve each CIEnvironment secret reference to the forge/broker secret name;
never copy its ref URI or resolved value into YAML. CI_TOKEN above illustrates
name-only binding. Repeat approval and protected-branch guards for **all** jobs
using secrets, deploy handoff, registry pushes or flag operations, even without
a rollout. Choose CIEnvironment per reviewed binding. Render branch restrictions
from the protection patterns, not the illustrative main/release guard verbatim.

For canary, blue-green and rolling, use the same protected rollout job shape,
CI_CAPABILITY=ci-deploy-handoff and preserve strategy in CI_ROLLOUT. The project
adapter binds traffic increments, slot swaps or batch updates respectively to
reviewed implementations. For flag, CI_CAPABILITY=progressive-rollout; explicit
step.capability overrides the default. All four strategies require gates and
verified rollback; do not reduce rollout to an unguarded shell deployment.

Concrete strategy substitutions for the protected rollout fragment (JSON env
values, not extra workflow keys):

| strategy | CI_CAPABILITY | CI_ROLLOUT step interpretation |
|---|---|---|
| canary | ci-deploy-handoff | `{"strategy":"canary","steps":[{"weight":10,"pause":"5m"},{"weight":100}]}` — hand off each traffic weight to the bound receiver. |
| blue-green | ci-deploy-handoff | `{"strategy":"blue-green","steps":[{"weight":0,"pause":"5m"},{"weight":100}]}` — validate the inactive slot, then switch only after health PASS. |
| rolling | ci-deploy-handoff | `{"strategy":"rolling","steps":[{"percentage":25,"pause":"5m"},{"percentage":100}]}` — bind percentages to reviewed batch counts. |
| flag | progressive-rollout | `{"strategy":"flag","steps":[{"percentage":5,"pause":"10m"},{"percentage":100}]}` — resolve flag cards/provider, gate each exposure ramp. |

These abbreviated substitutions illustrate strategy only. Preserve the source's
full gates and rollback policy in CI_ROLLOUT as the YAML fragment requires;
require the bound default health gate when a step has no named gate. Missing
health observations or last-known-good rollback bindings block installation.


## Capacity profile projection (#4526)

Before projection, use the existing `renderWithConstraints` preflight; see
`$AIWG_ROOT/docs/frameworks/cicd-complete/constraint-profiles.md` (capacity).
For each job, resolve `runner_pool` or `runner.default_pool` against the bound
CIEnvironment `runner.pools`. Use explicit `runner_labels`, otherwise the pool's
labels (then `runner.labels`). Emit these exact labels as `runs-on`, and an
explicit `job.timeout_minutes` as `timeout-minutes`. Keep capability inputs,
branch triggers, protection, dependency and GatePack bindings unchanged. Never
substitute hosted labels or reduce the main pool cap to the PR cap. Apply the
same reviewed capacity bindings to synthesized gate and rollout jobs; require
separate timeout measurements for those jobs before installation.

```yaml
# Capacity-main fixture job fragment; all existing capability steps remain.
runs-on: [self-hosted, linux, main]
timeout-minutes: 4
```

Resolve every emitted label with `cicd-gitea-runner-labels` against the reviewed
act_runner registration. Report **not expressible** for native runner scale-set
minRunners/maxRunners: this renderer has no act_runner scaling API. Hand the
reviewed inventory to an operator-owned autoscaling adapter; do not emit ARC
values for Gitea.

For both providers, spot/zone placement, packing affinity and scheduler resource
weights are **not expressible** without a reviewed Kubernetes runner adapter.
Surface these gaps in the render receipt; blocking policies require a verified
adapter before installation. Do not generate NodePools or claim live compliance.
Keep `build-time-budget` gates for performance; investigate timeout hits as hangs.

## Ordered shared workspace and matrix projection (v1)

Use the shared contract at
`$AIWG_ROOT/docs/frameworks/cicd-complete/ci-schema-contracts.md` and preflight
`renderWithConstraints` with executionBindings before projection. Resolve
job.environment against the declared CIEnvironments, or the sole legacy default.
Verify both runner label pools against reviewed local registration inventory;
retain trust, mode, image/runtime and evidence in the receipt, with live
registration explicitly unverified. Unknown or ambiguous selection blocks preview.
Emit container mode as native job.container with the reviewed digest-pinned image.
Never inject the environment reference into capability inputs.

For `job.steps`, replace the illustrative checkout/cache/invocation/upload list
above with exactly the source's ordered invocations. Emit each source step id as
provider step id; preserve optional step name/env. All steps use one job workspace
per matrix leg: never split installation/build/consumption across needs edges.
For each invocation use the reviewed capability_command and CI_BINDINGS path;
set CI_CAPABILITY=step.capability, CI_INPUTS=step.inputs JSON,
CI_ENVIRONMENT=resolved environment name and CI_RETRY from job.retry when present.
Map checkout/cache/upload capabilities to their reviewed pinned implementations;
no implicit helper steps inside an explicit ordered list. Keep all existing
privileged job guards, approvals and secret protections; move prerequisite
approval to a separately reviewed helper job when required by the complete map.

Map optional job.name/env unchanged. Translate strategy.fail_fast to fail-fast,
and strategy.matrix.dimensions to native matrix axes; retain include/exclude.
Keep `${{ matrix.key }}` unchanged only in scoped names/env/inputs. Preflight
checks every key on every leg; never pass unresolved shard references to adapters.
For example, the following job fields extend the existing job fragment:

```yaml
name: Default tests (shard ${{ matrix.shard }}/4)
strategy:
  fail-fast: false
  matrix:
    shard: [1, 2, 3, 4]
env:
  TEST_SHARD: ${{ matrix.shard }}
```

Record every source/provider job and step id in the receipt along with expanded
legs, environment and workspace scope. Validate previews using the existing CLI
`--workflow` and `--execution-bindings`; ci-drift-check compares these same fields.
Golden: `$AIWG_ROOT/test/fixtures/cicd/rendered/gitea-actions/ci-pipeline-ordered.yml`.
It preserves nine groups/82 ordered steps and 17 legs as a legacy compatibility example.
For the complete governed binding example use ci-pipeline-controls.yml and the
paired governed-controls inputs described in the README below.


## Runtime, predicates and capability bindings (v1)

Apply the [governed controls and capability bindings](../README.md#governed-controls-and-capability-bindings)
for ci-install-dependencies, ci-build, ci-verify-source, ci-runner-diagnostics,
ci-evidence-trace, ci-test 2.0.0 and ci-coverage 2.0.0. Preserve every CI_INPUTS
field. Copy workflow/job concurrency, job/step predicates, timeouts and all env
scopes; require matching CIEnvironment execution inventory. Unsupported controls
block at their exact source location. Failure evidence uploads use always().

## Direct lowering and runtime acceptance (#4479/#4482)

Direct-lowered invocation env includes reserved `CI_BINDING: job-id/step-id` to
select the exact reviewed implementation without guessing from capability name.
For ordered job forms use `ordered-actions/v1` in CIRuntimeBindings, the existing
`lowerJobExecution` via `renderWithConstraints`, and `renderRepeatably` as specified
in [the versioned binding contract](../README.md#versioned-bindings-and-independent-repeatability-recipe-130).
Review the binding schema and the paired ordered/controls goldens together.
No workflow installation follows from a repeatability PASS. Retain the receipt's
input/binding-plan/template/pin/output/semantic digests, source/step mapping,
preflight diagnostics and runtime verification result. Mark provider acceptance
unverified until the target validator has accepted these exact output bytes.

Runtime is HOLD until every invocation has an installed version-matched capability,
reviewed digest-pinned implementation and actual evidence satisfying its installed
verification predicate. Always-run collection must propagate the first failure.
The clean local lint fixture exercises this boundary without running a pipeline.
Unsupported native controls and protected/rollout paths block direct lowering;
retain the inert recipe for review rather than emitting installable loss.
