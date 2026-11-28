# Constraint profiles

Constraint profiles are opt-in design policies, separate from GatePacks that
judge runtime results. A pipeline inherits profiles through the named
`CIEnvironment` documents in `CIPipeline.spec.environments`. With no environment
profile, projection and validation retain their existing behavior.

The draft-07 contracts live beside CIPipeline and CIEnvironment under
`$AIWG_ROOT/agentic/code/frameworks/cicd-complete/schemas/`:

- `constraint-profile.schema.json`: `ConstraintProfile`, API version
  `constraints.cicd.aiwg.io/v1alpha1`.
- `constraint-definition.schema.json`: `ConstraintDefinition`, the same API version.
- `ci-environment.schema.json`: optional `spec.constraints` references and overrides.

## Select and override

```yaml
spec:
  runner:
    labels: [linux]
  constraints:
    - profile: aiwg:cicd-complete/enterprise-cost
```

`enterprise-cost` is selectable only through an explicit environment reference.
The family sections below describe the installed policies and profile defaults.

A populated profile references installed definitions by stable dotted `id`:

```yaml
apiVersion: constraints.cicd.aiwg.io/v1alpha1
kind: ConstraintProfile
metadata:
  name: example:reviewed-policy
spec:
  constraints:
    - id: example.required-input
      enforcement: advisory
      params: {label: reviewed}
      rationale: Explain why this team selected the constraint.
```

An environment reference can contain `overrides`, an array of `{id,
enforcement?, params?}`. At least one override field is required. Enforcement is
explicit on every profile entry: `off` skips evaluation, `advisory` emits a
warning, and `blocking` refuses projection on a violation. All diagnostics name
the constraint ID and the affected job, pool or other subject.

Parameters merge shallowly: definition schemas validate the profile values and
the final profile-plus-override values, even for `off`. Nested override objects
replace the corresponding profile object. No implicit defaults are inserted.
Override IDs must exist in the installed registry and selected profile. Unknown
profiles, duplicate IDs, duplicate references and overlapping profiles fail;
resolve overlaps explicitly instead of relying on ordering. The unbound
environment schema rejects every override ID; the registry binds its
`knownConstraintId` definition to an enum of installed IDs before validation.
Structural profile validation alone does not establish reference validity.

## Define and extend

Definitions live in `constraints/`, one JSON or YAML file per ID. Each has
`metadata.name` equal to the stable ID, and `spec` containing:

| Field | Meaning |
|---|---|
| `params` | A strictly compiled draft-07 JSON Schema for parameter objects |
| `rationale` | Why the constraint exists |
| `tradeoff` | The cost or compromise the policy makes |
| `check.phase` | `schema`, `render-time` or `audit-time` |
| `check.validator` | A named checker supplied by the consuming validator host |

The built-in checker `json-schema` also requires `check.target` (`pipeline`,
`environment` or `job`) and `check.assertion`, a strict draft-07 schema applied to
each target. It checks structural assertions; it does not interpolate parameters.
Parameter-dependent families supply named synchronous checker hooks receiving
`{pipeline, environment, params, phase}` and returning an array of
`{subject, message}` violations. Missing hooks, thrown errors or malformed
results fail validation. Loading an extension never executes its code.
Schema-phase checks run in every phase; other checks run in their declared phase.
A render receipt does not establish an audit-phase result.

Use the existing `WorkflowExtension` in `ADDON.yaml` with `spec.extends:
cicd-complete`, `spec.constraints: auto-discover` and optionally
`spec.profiles: auto-discover`. Put definitions under `constraints/` and profiles
under `profiles/`. Pass installed extension roots explicitly; the validator
never scans a user's HOME. Duplicate definitions or profile names fail loading.
The offline fixture extension under `test/fixtures/cicd/constraints/extension/`
demonstrates this mechanism without shipping an enterprise policy.

## Validate before rendering

The shared local validator is
`$AIWG_ROOT/agentic/code/frameworks/cicd-complete/validators/constraints.mjs`.
Run it before projecting any provider template:

```bash
node "$AIWG_ROOT/agentic/code/frameworks/cicd-complete/validators/constraints.mjs" \
  pipeline.yaml environment.yaml --profile team-profile.yaml \
  --extension installed-extension-directory
```

Repeat `--profile` and `--extension` as needed. Supply every environment named
by the pipeline. The command emits JSON results, diagnostics on stderr, and exits
nonzero on blocking violations or invalid contracts. Use `--phase audit-time`
for audit checks. It makes no provider calls and writes no workflows.

Programmatic template consumers call `renderWithConstraints(pipeline,
environments, registry, project, {warn, validators})`; `project` runs only after
preflight succeeds. `loadConstraintRegistry` loads contracts and binds the
CIEnvironment schema; `resolveEnvironmentConstraints` returns effective entries;
`validateConstraints` supplies the same checks for schema/render/audit consumers.
Run the local preflight again whenever the inputs or installed definitions change.

## Capacity family (#4526)

All seven entries default to **advisory** in `enterprise-cost`; none applies
without profile selection. Override individual entries to `blocking` after
reviewing inventory and measurements. Built-in named hooks run in schema,
render and audit phases through `validateConstraints` and the local preflight.
Static inventory checks do not establish the state of a live runner cluster.

| Constraint | Default parameters and check | Cost or latency trade-off |
|---|---|---|
| `capacity.spot-first` | `on_demand_pools: [ops-critical, database]`; all other runner/build pools use spot. `spot_weight` must exceed `zone_weight`, preferring spot across zones. | Interruptions cost reruns; critical on-demand exceptions cost more. |
| `capacity.scale-to-zero` | `min_runners: 0`; every pool explicitly sets `minRunners: 0`. | Idle cost disappears; cold starts add latency. |
| `capacity.pool-caps` | `pool_caps: {pull-requests: 4, merge: 7, bisect: 7, main: 18}`; every declared pool sets `maxRunners` equal to measured `peak_runners`, within its reviewed cap. | Caps queue bursts; larger caps require measurements and spend more. |
| `capacity.pack-for-consolidation` | `minimum_packing_weight: 80`; `packing_weight` exceeds `resource_weight`, allowing quiet nodes to drain. | Denser placement increases contention and correlated failure exposure. |
| `capacity.main-pool` | `main_pool: main`, `main_branch: main`; main jobs select this declared pool with distinct routing labels. | Dedicated capacity fragments utilization; scale-to-zero limits idle cost. |
| `capacity.self-hosted-only` | `allowed_labels: [self-hosted, linux, pull-requests, merge, bisect, main]`; every pool/job uses declared self-hosted labels, with no hosted fallback. | Operators own maintenance, isolation and availability. |
| `capacity.job-timeouts-are-ceilings` | `min_multiple: 3`, `max_multiple: 5`; every job has `timeout_minutes` in that range times measured `median_minutes`. | Generous ceilings delay hang detection; hits require investigation, never automatic increases. |

Declare inventory under `CIEnvironment.spec.runner.pools`, an array of named
pools with `labels`, `capacity_type` (`spot` or `on-demand`), `minRunners`,
`maxRunners`, `peak_runners`, `spot_weight`, `zone_weight`, `packing_weight`
and `resource_weight`. Names must be unique. Weights are integers from 0–100
(spot and packing at least 1). Keep peak and median observations in the existing
assessment evidence; these fields are reviewed measurements, not live spend.
Build pools belong in this inventory too. An allowed critical pool still needs
scale-to-zero, cap, packing and label policy, or explicit per-constraint overrides.

Each CIPipeline job may set `runner_pool` and `runner_labels`. Pool selection
falls back to `runner.default_pool`; labels fall back to the selected pool's
labels, then `runner.labels`. A selected pool must exist and every routing label
must be allowed. Specify `timeout_minutes` (positive integer) and
`median_minutes` (positive number) on each job; no timeout is inferred or raised.
The unchanged `ci-test`, `ci-cache` and build capabilities keep their own inputs;
capacity fields are job metadata, never shell arguments or capability inputs.

Use separate main and pull-request pipeline documents. Every job of a main push
pipeline must select the main pool; a pipeline also triggered by pull requests
cannot share that pool. Missing push branch filters and wildcard filters are
conservatively treated as including main; manual and scheduled pipelines also
require the main pool. Non-main pipelines cannot select it. This avoids claiming
per-event isolation from a workflow whose jobs have no per-event routing model.
Main capacity is not silently downsized: its reviewed measured cap is rendered
unchanged (18 in the reference profile), independently from PR capacity (4).

### Capacity rendering and limits

The existing GitHub/Gitea Actions templates project each selected pool's labels
into `runs-on` and each explicit timeout into `timeout-minutes`. Preserve branch
triggers and all existing capability, secret, gate and protection bindings.
The GitHub template can additionally emit reviewed ARC scale-set values with
`minRunners` and `maxRunners` when the operator binds an ARC installation. Gitea
act_runner has no equivalent native scale-set contract here: report **not
expressible** for its runner scaling. A GitLab target has no installed rendering
extension in this framework: report **not expressible**, do not invent output.

Spot/zone affinity, pod packing and scheduler resource weights require an
operator-owned Kubernetes runner adapter. Without a reviewed adapter report
**not expressible** for those fields; names/weights in inventory alone do not
prove placement. Do not generate autoscaler NodePools. Existing
`aiwg:cicd-complete/build-time-budget` gates continue judging observed build
elapsed time via `maxBuildSeconds`; timeout ceilings detect hangs and do not
replace that performance gate or raise its budget.

Synthetic fixtures under `test/fixtures/cicd/constraints/capacity/` exercise idle
runners, absent caps, unapproved on-demand, hosted labels, absent timeouts and
main on PR capacity. Both preflight and audit report constraint IDs and subjects.
