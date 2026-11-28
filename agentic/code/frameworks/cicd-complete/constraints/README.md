# Constraint definitions

Place one ConstraintDefinition JSON or YAML file per stable dotted ID here.
Extensions use the same directory with `spec.constraints: auto-discover` in their WorkflowExtension.
See `$AIWG_ROOT/docs/frameworks/cicd-complete/constraint-profiles.md` for fields,
checker hooks, per-constraint enforcement and profile composition.

## Capacity family (#4526)

Seven `capacity.*` definitions check declared runner pools, job placement and
measured timeout ceilings. Selecting `enterprise-cost` enables advisory checks;
environment overrides can make each blocking or off. See the capacity section
of `$AIWG_ROOT/docs/frameworks/cicd-complete/constraint-profiles.md` for inputs,
provider mappings, defaults and trade-offs. No NodePools are generated.
