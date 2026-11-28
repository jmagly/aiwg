# Constraint definitions

Place one ConstraintDefinition JSON or YAML file per stable dotted ID here.
The opt-in `enterprise-cost` profile ships seven advisory capacity constraints
followed by eight blocking pipeline-shape constraints.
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
