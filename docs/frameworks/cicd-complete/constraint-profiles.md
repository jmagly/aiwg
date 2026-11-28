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

`enterprise-cost` is an empty, selectable foundation in this contract release.
It imposes no capacity, pipeline-shape or recovery policy. Those definitions and
profile defaults belong to the following constraint-family releases.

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
