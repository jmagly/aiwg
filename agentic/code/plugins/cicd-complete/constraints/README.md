# Constraint definitions

Place one ConstraintDefinition JSON or YAML file per stable dotted ID here.
The opt-in `enterprise-cost` profile ships seven advisory capacity constraints,
eight blocking pipeline-shape constraints, then seven recovery constraints.
Extensions use the same directory with `spec.constraints: auto-discover` in their WorkflowExtension.
See `$AIWG_ROOT/docs/frameworks/cicd-complete/constraint-profiles.md` for fields,
checker hooks, per-constraint enforcement and profile composition.

## Capacity family (#4526)

Seven `capacity.*` definitions check declared runner pools, job placement and
measured timeout ceilings. Selecting `enterprise-cost` enables advisory checks;
environment overrides can make each blocking or off. See the capacity section
of `$AIWG_ROOT/docs/frameworks/cicd-complete/constraint-profiles.md` for inputs,
provider mappings, defaults and trade-offs. No NodePools are generated.

## Pipeline shape (#4527)

The eight pipeline-shape definitions are opt-in through `enterprise-cost`:
`pr.verdict-budget`, `pr.oversize-moves-to-main`, `pr.cancel-superseded`,
`main.single-flight-batches`, `main.publish-qualified-tree`,
`build.registry-is-cache`, `merge.label-gated`, `gates.laptop-reproducible`.
Each profile entry explicitly selects blocking enforcement; environments may
choose advisory or off. Their built-in named hooks check the GitHub Actions
preview and reviewed project adapter bindings in every validation phase.
See the pipeline-shape section in
`$AIWG_ROOT/docs/frameworks/cicd-complete/constraint-profiles.md` for the
binding contract, provider limits, recovery prerequisite and trade-offs.

## Red-main recovery (#4528)

The recovery family adds seven opt-in `recovery.*` definitions after capacity
and pipeline shape: main-green-gate, bisect-revert, keep-migrations,
repair-ships-on-red, repair-migrates-with-repair, backpressure-bound and fix-forward.
Safety controls default to blocking; measurement and response policy are advisory.
Each entry supports environment overrides including `off`. Named built-in hooks
live in `validators/recovery.mjs`; no project recovery implementation is executed.
See the recovery section of
`$AIWG_ROOT/docs/frameworks/cicd-complete/constraint-profiles.md` for job bindings,
offline evidence, run-history units and the repair-migration deadlock example.

## Agent proposals (#4529)

Assessments and audits report each selected constraint. New patterns are drafted
with `validators/constraint-proposals.mjs` and are not written into this
directory. Adoption of an operator profile requires a recorded answer from the
native question tool. See
`$AIWG_ROOT/docs/frameworks/cicd-complete/agent-guide.md`.
