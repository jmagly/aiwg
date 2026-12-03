# Gitea Actions provider extension

WorkflowExtension v1 for cicd-complete; target `gitea-actions`.
Discover `cicd-gitea-actions-workflow`, then read
[the renderer template](templates/cicd-gitea-actions-workflow.md),
[provider safety rule](rules/cicd-gitea-actions-safety.md) and
[pin manifest](templates/ci-action-pins.txt). Install with `aiwg use cicd-gitea-actions`.

The package lives in `agentic/code/extensions/` because
`src/cli/handlers/use-additive-bundles.ts:getAllExtensions` scans exactly that
location for manifest.json. Its disallow set only excludes api-adapter. Nested
framework scaffolds are not discovered by this loader. No registration edit is
needed. Templates are inert agent inputs, not CI hooks; do not use
`--ci-hooks-enabled` or copy these files into AIWG's forge directories.

## Rendering contract (D2 revisited, #4479/#4482)

Inputs: reviewed CIPipeline, resolved CIEnvironment resources, installed
OpsCapabilities/GatePacks, project feature_flags.provider, and a reviewed binding
plan for runners, environments, runtime, artifacts and capability implementations.
Validate references, cycles, unique job ids, provider id syntax and required inputs.
Never silently sanitize ids, discard retry policy or choose among environments.
For multiple environments require an explicit typed job.environment reference. Unsupported trigger
filters or native controls are blocking findings, never silently omitted fields.

Emit one job per source job with its exact id. `needs` is the union of job
depends_on and terminal jobs of predecessor stages; add applicable gate jobs.
A stage terminal includes its rollout/gate job. Top-level gates run after all
jobs (including rollout) of their named stage and block all downstream stages.
Rollout-local gates run after their named stage, before promotion; a gate whose
`after` names its own rollout stage runs after that stage's base jobs to avoid
a cycle. A single-job stage has no synthetic dependency; an explicit matrix
retains its native strategy and shared workspace per leg. Allocate helper
ids deterministically (stage + suffix); collision is a blocking finding. Order
jobs topologically, break ties by source order, preserve mapping key order.

Map push/pull_request branches and paths directly; schedule cron becomes a list
entry, manual becomes workflow_dispatch. For manual/schedule branch/path filters,
emit an explicit preflight check against the event revision/changed paths (or block
if history is unavailable). Multiple push/PR definitions need reviewed union
semantics; block if merging branches/paths would broaden their pairwise matches.
Never add pull_request_target. Record input/template/pin/output SHA-256 digests,
versions, bindings, output path and helper-id mapping in the render receipt.
Same reviewed inputs must yield the same bytes.

## Runtime adapter boundary

The fenced workflow is a recipe, not a standalone runnable pipeline. Replace
bracketed placeholders from the binding plan. The `ci/*.mjs` paths denote
**user-owned, reviewed adapters**, not AIWG commands or scripts shipped here.
Stop installation until they exist and provider validation passes. Do not invent
`aiwg ci-render`, an execution engine, or substitute echo/success for a capability.
Adapters must run on a provisioned, version/checksum-pinned Node runtime; checkout
is credential-free. They resolve installed capability definitions and their real
implementations, validate all required inputs, invoke verification and return
nonzero on missing evidence, HOLD, rollback or failure. Reports are sanitized JSON
under ci-evidence/ with immutable revision and digest; never print credentials.

- `ci/capability.mjs`: consumes CI_CAPABILITY, CI_INPUTS JSON, CI_RETRY JSON,
  CI_ENVIRONMENT and CI_BINDINGS (reviewed project path). Merge only explicit
  supplemental bindings; retain original inputs and evidence. Retry never masks
  an earlier test failure; max_attempts is a diagnostic bound, backoff is honored.
- `ci/gate.mjs`: consumes CI_GATE JSON (pack, after, parameters), obtains fresh
  evidence for the exact upstream revision and evaluates the installed GatePack.
  Only PASS exits zero; missing evidence/HOLD/ROLLBACK block dependent jobs.
  Resolve upstream reports by immutable run/revision and digest from the reviewed
  artifact-store binding, never another job's local filesystem or a mutable latest.
- `ci/rollout.mjs`: consumes CI_ROLLOUT JSON, CI_CAPABILITY, CI_ENVIRONMENT and
  CI_BINDINGS. For each ordered step, invoke its capability override or the stage
  default; pass weight/percentage and resolve all required capability inputs.
  Wait the pause and propagation allowance, evaluate the step gate and bound
  health gate with fresh evidence, then advance only on PASS. Use
  CI_HEALTH_GATE or the bound default `aiwg:cicd-complete/progressive-rollout-health`
  for steps without a named gate. For flag, delegate this to progressive-rollout
  (provider from feature_flags.provider); provider none requires recorded manual
  approval per ramp. Missing configuration or experiment safety holds progression.
  A handed-off rollout_ref must reach verified completion before the next ramp.
  HOLD/timeouts stop promotion; ROLLBACK invokes rollback.capability only for
  the configured on signals, supplies last-known-good references and verifies
  restoration. Manual rollback is an authorized operator invocation, never an
  automatic success-path step. No continue-on-error or unconditional promotion.
- `ci/approval.mjs`: checks CI_ENVIRONMENT, CI_PROTECTION JSON, event revision,
  branch and approval identity before any step receives secrets. It requires an external approval and secret-broker attestation; a Boolean workflow input is never approval.

Persist rollout state by revision and environment so job retries cannot repeat
unsafe promotion. Resolve flag bindings from the existing SDLC card at
`$AIWG_ROOT/agentic/code/frameworks/sdlc-complete/templates/deployment/feature-toggle-card.md`;
never infer a vendor or copy flag lifecycle planning into this extension.

## Gitea runner labels and protection

Logical [linux, ci-runner] labels require an operator-owned act_runner inventory
mapping to execution mode and a digest-pinned image or attested host/runtime.
The fixture's PR pool uses [linux, ci-untrusted]; the privileged pool uses
[linux, ci-runner]. Each job gets a disposable isolated workspace; a reusable
privileged host must never execute fork code. Invoke cicd-gitea-runner-labels
read-only during render preflight for both pools. Unknown labels block rendering.

Do not emit GitHub environment/permissions keys and claim enforcement. Bind the
logical environment through CI_ENVIRONMENT and external approval/secret-broker
policy. The broker must verify the exact revision, two distinct reviewers and
main/release/* restriction before issuing CI_TOKEN. Without such enforcement,
report protected delivery unsupported and keep only the inert preview. Approval
runs before the capability step receives secrets; no secrets on PR steps.
Gitea's GitHub-compatible expressions use the github context in this recipe;
verify event/ref semantics against the target server/act_runner before installing.
Explicit GitHub action URLs avoid instance-dependent default action origins.
Use the v3 artifact protocol and v3 cache pin here; verify server compatibility.

## Golden previews and validation

`test/fixtures/cicd/rendered/gitea-actions/ci-pipeline-{canary,flag}.yml`
are manually projected previews following this recipe and ci-environment.json.
They preserve partial source inputs; the binding plan must supply required
runtime inputs, artifact references, gate evidence and flag-card bindings before
execution. No runtime adapters or secret values ship with a preview. The canary
uses all four trigger types; flag is the matrix-free single-job stage example.
The Gitea flag fixture explicitly projects the GitHub-only source as a cross-provider
template test; a real render requires the user to add gitea-actions to targets.
The fixture adds the default progressive-rollout-health gate for flag safety.
Run `nice -n 19 npx vitest run test/unit/workflow/cicd-provider-rendering.test.ts --config config/vitest.config.js`.
YAML parsing and static checks do not prove forge acceptance or deployment.
Record provider validator availability and controlled-trial results separately.

Ordered job/matrix/environment projections follow the additive v1 contract at
`$AIWG_ROOT/docs/frameworks/cicd-complete/ci-schema-contracts.md`. See the recipe's
ordered workspace section and the paired ci-pipeline-ordered.yml goldens.


## Governed controls and capability bindings

Recipe revision 1.2.0 adds optional fields within CIPipeline/CIEnvironment v1.
Use the existing `renderWithConstraints` and `--execution-bindings` preflight;
`ci-drift-check` checks the same reviewed preview. New examples live under
`$AIWG_ROOT/test/fixtures/cicd/governed-controls/`: gitea-actions-pipeline.json,
gitea-actions-bindings.json and environments.json. The paired golden is
`$AIWG_ROOT/test/fixtures/cicd/rendered/gitea-actions/ci-pipeline-controls.yml`.
These are versioned inert binding plans; reviewed implementations and live provider validation remain
installation prerequisites. Fixture report digest placeholders are not measured
results. Replace them with independently verified reports before acceptance.

Project `spec.env`, job.env and step.env to their exact native scopes without
flattening; provider precedence is workflow < job < step. Preserve string values,
including event before/after SHA, serve timeout, shard, performance and cache env.
Reserved CI_CAPABILITY/CI_INPUTS/CI_ENVIRONMENT/CI_BINDINGS/CI_BINDING/CI_RETRY keys are rejected
at every scope. Do not interpolate env values into shell commands.

Map job/step.if verbatim to native `if`; omit it only when absent in source.
Omission has native success semantics. Explicit `${{ always() }}` uploads still
run after substantive failure; `${{ success() }}` retains the success gate.
Push-only identity verification and push/main sandbox predicates must retain both
event and branch restrictions. Validate provider contexts against the reviewed
server; GitHub requires github.* and Gitea uses its reviewed gitea.* context (or
explicitly reviewed compatibility aliases). Never replace them with literals.
Unsupported expression or provider feature blocks with the full source pointer,
for example `/spec/concurrency/group` or `/jobs/test/steps/step-02/if`.
The ordered-actions/v1 direct lowering below preserves reviewed expressions as data; it does not evaluate provider expressions.

Map job.timeout_minutes and step.timeout_minutes to positive native
timeout-minutes. Workflow/job concurrency maps group unchanged and
cancel_in_progress to cancel-in-progress, including explicit false. Never infer
concurrency or timeout ceilings from a runner label. Resolve environment.execution
against reviewed inventory: container mode requires the exact versioned digest
image and exact runtime/npm identity. Emit job.container for container mode only.
Host/hosted mode requires an explicit trusted registration and externally reviewed
attestation_ref plus SHA-256 attestation_digest matching the environment policy;
no container may be emitted on that path. Gitea cannot claim hosted execution.
An ubuntu-latest label alone proves neither hosted infrastructure nor runtime.
Inventory/live verification are distinct; record live state as unverified.

| Capability | Required provider binding and acceptance semantics |
|---|---|
| ci-install-dependencies | Preserve manifest/lock paths and SHA-256, revision, runtime_evidence and exact npm version in CI_INPUTS; locked maps to npm ci. Native-feature consumes a verified base install and the exact package.json features:sqlite script, better-sqlite3@12.8.0, original flags, resolved version and load/ABI probe. Hash manifest/lock before and after. |
| ci-build | Keep build and build:cli targets distinct, binding dependency/runtime evidence, unchanged lock and exact nonempty output paths. Retain artifact digests and elapsed seconds including retries. Root build's nested CLI/install/web-build phases appear separately in the binding plan. Cockpit install/build/typecheck/test/smoke and release-discovery validation/test/package phases retain separate ordered bindings and child statuses. |
| ci-verify-source | Push before/after env and CI_INPUTS select the complete push-range. Checkout fetch_depth 0 maps to pinned checkout fetch-depth: 0, persist-credentials: false, and a verified non-shallow repository. Resolve trust policy outside source; propagate every identity, signature, history or verifier error. |
| ci-runner-diagnostics | Four source observations select allowlisted read-only runner-headroom/build-output probes with 10-second and 4096-byte bounds. Preserve observed/unavailable/error and original exits; collection success supplies no test verdict. |
| ci-evidence-trace | Bind offline-evidence to the reviewed evidence-v1 adapter; retain per-case verdict/reason/trace digest and original harness exit. Feed verified gate_value to evidence-verdict, never collector exit. FAIL/NOT-EXPRESSIBLE cannot become PASS; missing/invalid reports emit no observation and HOLD. |
| ci-test 2.0.0 | Preserve revision, command, report_adapter and exact expected_suites. Require independently verified reports for every suite, original statuses and positive actual totals. Both sandbox lanes first emit a separate revision-bound user-namespace probe. Verified absence plus explicit policy/reason records NOT_APPLICABLE with null totals; unknown/missing probe HOLDs. Neither skipped result nor collector success passes a test. Exclusion requires separate review. |
| ci-coverage 2.0.0 | Preserve exact suite/report paths and digests, metric, slice and adapter; each slice separately binds coverage-floor. Preserve threshold exits inside suite commands. The four coverage roles are explicit in coverage_roles: measured testing-quality, per-file audit-foundations, enforcement proof as ci-lint validation, and changed-code validators/adapters. Absent buckets emit no totals or coverage and require separate exclusion review. |

Upload bindings preserve artifacts, destination_ref, retention_days,
if_no_files_found: error and source_status_ref in CI_INPUTS. Resolve the pinned
upload action from ci-action-pins.txt; project the native fragment below through
the reviewed implementation, preserving the source id, predicate and scoped env:

```yaml
if: ${{ always() }}
with:
  name: "[reviewed artifact name and revision]"
  path: "[reviewed evidence paths, including original status receipt]"
  retention-days: 7
  if-no-files-found: error
```

Capture substantive status before always-run collection, then re-propagate it.
A successful upload cannot clear a prior failure. Missing evidence must fail;
compare evidence input snapshots with accepted bindings and recompute actual
report/artifact digests before setting verified flags. Keep absent/invalid probe,
suite, coverage and trace evidence visible without emitting a passing gate value.
Check the offline failure-evidence.json and skipped-sandbox.json vectors alongside
both provider goldens; these prove contract preservation, not live execution.


The controls golden projects five dependent gate jobs: evidence-verdict plus one
coverage-floor evaluation per selected slice. Each uses pinned checkout, the
reviewed container/runtime, explicit timeout and always() to report missing
failure evidence as HOLD. `CI_GATE_BINDING` selects exactly `trace` or
`coverage:<slice>` from CI_BINDINGS; require the matching `bindings.gates` job
entry and reject absent/ambiguous selections. CI_GATE remains the source gate
JSON. Download the selected immutable run/revision artifact, verify its actual
report/blob digests and original statuses, then evaluate the pack. Never use the
collector exit or pool coverage selectors. The conformance upload retains
ci-evidence/ alongside the original coverage paths so helpers do not depend on
another job's local filesystem. Gate success requires verified observations;
missing/invalid evidence exits nonzero. This is a binding contract for the
project-owned gate adapter, not a shipped runtime implementation.

## Versioned bindings and independent repeatability (recipe 1.3.0)

Use `$AIWG_ROOT/agentic/code/frameworks/cicd-complete/schemas/ci-runtime-bindings.schema.json`
for CIRuntimeBindings (`apiVersion: cicd.aiwg.io/v1`). The existing constraint
registry exposes `validateBindings`; `--execution-bindings` validates versioned
plans before projection. Existing unversioned inputs remain preview-compatible;
they cannot authorize the reference runtime. Migration adds apiVersion, kind and
`render_contract: ordered-actions/v1` without changing CIPipeline/CIEnvironment v1.
Keep `fixture_only: true` on trial plans containing placeholder evidence.

`lowerJobExecution` in the existing `validators/job-execution.mjs` is the normative
direct lowering for ordered source jobs, native matrices, scoped env, reviewed
execution policies, explicit dependencies and the existing bound gate jobs. Call it
through `renderWithConstraints`, never install its raw result. JSON output is a
YAML subset, one invocation per line with source mapping order and a final newline.
No timestamps or implicit capability selection enter the output. Unsupported
rollouts, protected execution, duplicate triggers, filtered manual/scheduled events,
missing registrations, cycles and helper collisions block before projection.
The earlier rollout fragments remain inert agent recipes requiring separate review.
No approval, gate implementation or action acceptance is inferred from lowering.

Use `renderRepeatably(pipeline, environments, registry, project, options)` with
`executionBindings`, exact template bytes and pin-manifest bytes. The project
callback receives isolated `(pipeline, environments, bindings)` on each call.
Run each call in a fresh process for independent render state; the offline
repeatability tests exercise this with the complex ordered and controls fixtures.
Both results pass the existing source/invocation/matrix/gate checks and direct
contract checks, then must match bytes and parsed semantics. The receipt binds
input, binding-plan, template, pin, output and semantic SHA-256 digests plus job/step
mapping and matrix legs. Never treat equality of two serializer calls as proof.
Tests reject both changing output and repeatable but wrong triggers, matrices,
commands, dependencies and native controls. This is independent process state and
source-to-preview checking, not independent agent interpretation or forge acceptance;
a bug shared by lowering and its dependency/trigger plan can escape. Review those
mappings separately. Live provider validation remains an installation prerequisite.

The existing capability registry feeds `validators/runtime-bindings.mjs`:
`preflightRuntimeBindings` reports input pointers, missing implementations, installed
version/definition mismatches and implementation digest mismatches. A runtime entry
requires a digest-pinned `adapter` entry point matching `capability_command`, plus
a reviewed Node implementation path, SHA-256, capability definition SHA-256,
review reference and immutable evidence destination. `runBoundCapability` selects
one exact `CI_BINDING` (job-id/step-id) and input snapshot, uses a temporary HOME, invokes the reviewed
implementation with input/evidence file arguments, then executes the **installed**
capability's literal jq verification predicate without shell interpolation. jq 1.6
is sufficient; unsupported verifier forms block. Missing/invalid evidence blocks,
report files declared in evidence are hashed against actual local bytes, and a
nonzero original status or supplied first failure is never cleared by collection.
Automatic retries are unsupported and fail closed. Diagnostic retry adapters must
be reviewed separately. Output is bounded; child stdout/stderr are discarded.

The clean runtime fixture provides a reviewed real `node --check` lint implementation,
not a substitute for the other capabilities. Other runtime implementations, report
normalization, artifact-store downloads, gate/approval/rollout adapters, runtime
provisioning and provider validators must be reviewed and supplied by the operator.
The large governed-controls plans deliberately remain `fixture_only` and HOLD.
The reference does not certify self-asserted evidence flags: reviewed implementations
are responsible for independent report normalization and immutable revision binding.
Never bypass a missing implementation with echo or success.
