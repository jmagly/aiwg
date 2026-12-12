# Signed access roles

OpsRole and WorkflowRole access profiles restrict tool use, paths, blast radius,
HITL categories, gates and audit level. They complement worker selection roles
(`coding`, `reasoning`, `efficiency`). A selection role chooses a model; a signed
access profile limits what that worker may do.

Role compilation uses the existing default-deny authorization evaluator, worker
execution permissions, brief scope and HITL resolver. Deny wins over allow.
Existing approval settings remain in force. Incompatible external sandbox
combinations refuse rather than replace the existing sandbox.
`read_only` and `no_mutations` remove Write, Edit, MultiEdit and Bash. An absent
tool allow list allows no tools. `allowed_paths` contains relative path prefixes;
worker brief `allowedPaths` globs narrow those prefixes further. Symlink targets
must satisfy the same path ceilings. The signed management grant covers only role changes and assignments, plus an opaque role digest. It confers no operational effect authority. Roles do not authorize actions automatically:
required gates still escalate, and existing platform/HITL restrictions still apply.

## Review and approve

Preview a role without recording any authority:

```bash
aiwg roles compile /absolute/research.yaml --preview
```

Use the `aiwg_role_grant_request` MCP tool from a client supporting native form
elicitation. Supply `roleYaml`, `agent`, `repo`, `environment`, `principal`,
`delegationRef` and `expiresAt`. The person sees the exact YAML, digest, compiled
permissions, agent assignment, signer and delegation. Only an explicit native
confirmation records a standard-tier v2 grant in the existing effect ledger.
There is no CLI flag that creates a grant or substitutes text approval.

The signing key must belong to the named trust-root principal and delegation.
The delegation must cover standard tier, the repository, environment, resource
prefixes, `role.change`, `role.assign`, the compiled HITL categories, every
`role.tool.<lowercase-tool>` category, and `role.blast.<ceiling>`. A role wider
than that delegation escalates with `authorization-tier-unavailable`; an
administrative grant cannot be used to bypass this restriction in this slice.
The administrative action helper consumes a single-use receipt. Role compilation
and launch verification need a durable, revocable widening attestation bound to
the role and assignment; replaying or ignoring that receipt is insufficient.

## Compile and attach

Compile the exact approved YAML using the returned grant ID:

```bash
aiwg roles compile /absolute/research.yaml \
  --agent researcher --repo example/repo --environment local \
  --grant-id grant-EXAMPLE --output /absolute/research.bundle.json

aiwg roles verify --bundle /absolute/research.bundle.json \
  --agent researcher --repo example/repo --environment local
```

The bundle contains YAML, its digest, signer/delegation and the signed ledger
record reference. Its authority comes from that verified record, which binds the
exact digest, assignment and workspace. Editing YAML or assigning it to another
agent needs a fresh standard-tier grant. Expired, revoked, superseded, purged or
unverifiable grants confer no authority. Bundles are local to the approving
workspace and require its ledger and pinned trust root; they are not portable
bearer credentials. Output files must be new; compilation never overwrites one.

Use explicit flags to attach the profile during worker resolution:

```bash
aiwg models resolve --role coding --task implementation --group workers \
  --brief /absolute/brief.md --workdir /absolute/worktree \
  --final-output /absolute/result.json --role-bundle /absolute/research.bundle.json \
  --agent researcher --repo example/repo --environment local --format json
```

The brief must contain enforced scope:

```yaml
---
allowedPaths: [docs/**]
forbiddenPaths: [docs/private/**]
scopePolicy: reject
---
Read the documentation and report findings.
```

The resolver attaches the verified role, narrows the existing execution
permissions, and checks the installation's qualified `tools`, `paths`,
`roleGates` and `audit` controls. External controls also require a matching
qualified enforcing boundary. The boundary must apply all path ceilings
conjunctively, call the existing authorization/HITL resolvers for actions, and
honor the compiled audit level. Declaration alone does not qualify an installed
boundary. Claude, Codex and Muse map file actions through per-launch
`PreToolUse` configuration and the existing probed systemd boundary. Qualification
records the hook and boundary bytes in the existing installation scope. A failed
namespace probe leaves the role refused with `ISOLATION_UNAVAILABLE` and the
probe reason. The doctor baseline also retains an unqualified action gate until
hook activation/blocking under managed vendor policy has enforcing-installation
proof; a namespace probe alone cannot establish this. All three vendors remain
refused for signed-role dispatch until activation and blocking are proven.
Event names and accepted configuration alone do not qualify enforcement. A hook
trust flag vets the host command, and supplies no role or operational authority.

Saved dispatch plans re-resolve the bundle. Shell handoffs refresh the bundle
and signed ledger immediately before starting the worker. A tampered bundle
prevents invocation construction or launch. Action refusals explain their scope,
for example `Role 'research': tool Write is outside role permissions` or
`Role 'research': path outside role or brief`.

When `--authorization-bundle` and `--authorization-trust-root` accompany a role
binding, the existing worker authorization gate requires the proof's selected
grant and signed record hash to equal the verified role assignment's grant and
record. A valid proof for an unrelated grant refuses with the role named. This
check also runs on saved plans, one-shot launcher overrides and shell handoffs.

## Native vendor controls

Offline review on 2026-12-11 used installed CLI help and embedded hook
documentation: `codex-cli 0.163.0`, `Claude Code 2.1.337`, and
`Muse Code 1.4.28 (1.4.28-R10562.1)`. Commands were `codex --version`,
`codex --help`, `claude --version`, `claude --help`, and
`MUSE_NO_AUTO_UPDATE=1 muse --help`. No model inference is needed for the tests.

`codex-cli 0.172.0` and `Claude Code 2.1.346` were added on 2026-12-11 by
diffing `codex --help`, `codex exec --help` and `claude --help` against the
reviewed versions. The changes were additive only, and none touched a mapped
flag. Codex's new `exec --trust` persists project trust and is not used.
Each listed version is a reviewed mapping, not a qualification: an
installation still needs the live canary below. Any other version is
refused until it is reviewed the same way and added to `roleHookVersions`
in `src/models/worker-role-vendors.mjs`.

| Vendor | Native controls | Hook / OS disposition |
| --- | --- | --- |
| Codex 0.163.0 | Native sandbox, workdir/roots, deny-network config, never approval | A content-addressed launch file supplies TOML `-c hooks.PreToolUse=…` session flags, with `--ignore-user-config`. The documented `--dangerously-bypass-hook-trust` is used after vetting the digest-bound host command. No saved project trust or user config is written. Installed `hooks/list` confirms session-flags registration offline; permission blocking still requires a live canary. Native `read_file`/`write_file` inputs map to Read/Write; patch and shell tools refuse. No live acceptance claimed. |
| Claude Code 2.1.337 | Fixed file tools, restricted scope, nonprompting permissions | Content-addressed `--settings` registers synchronous PreToolUse. Restricted mode stays; safe mode is omitted because it disables hooks. No same-registration offline PreToolUse dispatcher is qualified; the live canary must prove activation, deny and read. Managed policy retains precedence. No live acceptance claimed. |
| Muse 1.4.28 | Disable-write/shell, workspace, never approval, approval judge off | Content-addressed launch config supplies JSON `-c hooks=…`; role runs select `--preset native-basic` and the existing per-run workspace trust flag. No user/project hook file is written. Native file names map to Read/Write/Edit/Glob/Grep; code wrappers and shell tools refuse. Offline echo-provider SessionStart activation does not prove PreToolUse blocking. Plugin `hook test` uses a different registration source; the same-overlay live canary remains required. `restricted` network is not deny-all egress. |


Claude's installed documentation specifies JSON stdin with `hook_event_name`,
`tool_name` and `tool_input`; JSON stdout uses
`hookSpecificOutput.hookEventName: PreToolUse`, `permissionDecision` and
`permissionDecisionReason`. Exit 2 blocks on infrastructure or audit failure.
Codex and Muse also use this denial envelope, but a permitted action returns `{}`
to continue through native permissions: their installed parsers reject bare
`permissionDecision: allow`. Multi-file `apply_patch` conservatively refuses;
no shell command is relabeled as a Read. If a selected Codex tool surface has no
native file reader, qualification refuses rather than granting shell access.
The hook uses a 20-second internal deadline under the vendor's 30-second timeout.
`--safe-mode` disables hooks and is therefore omitted for role launches;
`--restricted`, the fixed tool set, strict empty MCP config and disabled slash
commands remain. User/project settings are ignored by restricted mode; no user
settings are edited. Managed policies retain their vendor precedence.

Read, Write and Edit classify the actual path; Grep/Glob must establish scope for
every search candidate, refusing symlinks and unbounded or excluded subtrees.
Unknown tools, shell/code execution and administrative effects refuse. Protected
path classification cannot be relabeled by tool payload fields. Signed role
verification and the brief digest are rechecked for each decision. Hook settings
are content-addressed immutable launch inputs; changes refuse at launch. The
existing installation runtime closure pins the hook and its role/HITL dependencies.

The compiled audit levels previously had no writer. They now map to the existing
atomic filesystem activity log: minimal retains role, digest, decision, reason
and a digest correlating the launch;
standard adds tool and paths; verbose adds host-classified category and blast
radius. Raw tool contents are never logged. Audit failure blocks the action.
OS role launches require this filesystem backend and allow writes to the exact
audit file and the existing HITL receipt/ledger directories. The tool hook denies
operational access to these host metadata paths, even under a broad brief. The
ordinary artifact-root routing still applies.

Systemd role launches reuse the existing verification namespace probe and worker
unit builder. They never accept degraded isolation or native-sandbox substitution.
The root stays read-only, allowed existing mutation files receive ReadWritePaths,
and excluded files/symlinks receive InaccessiblePaths. The hook enforces the full
glob intersection, including new paths; this boundary currently grants no new-file
creation directories. Brief, bundle, settings and host metadata remain readable
for verification while the tool hook denies out-of-brief access. Deny-network
uses PrivateNetwork; it does not exempt a vendor's inference endpoint.

`--add-dir` widens directory access; it cannot narrow an existing workdir to a
brief's paths. Muse's `--trust-workspace` loads workspace instructions and does
not restrict paths. `--disable-sandbox` cannot enforce a role. An advertised
`--permission-profile` alone does not prove the selected profile enforces any
particular restriction. Codex read-only sandboxing does not disable Bash.

These controls are recorded inside the existing
`parallelism.clis.<cli>.invocationProfile` installation record created by
`aiwg doctor --probe-workers --qualify`. Its existing scope digest includes the
adapter metadata and runtime closure. Mapping metadata or renderer changes
therefore invalidate the recorded qualification. Native mappings
are help-evidenced only at the listed versions; another version requires review.
This introduces no separate qualifier or approval store.

Offline tests in `test/unit/models/worker-role-hooks.test.ts` cover rendering,
Write/Edit and outside/excluded/symlink refusals, every decision's audit record,
inside-read permission with the existing HITL gate, tampered bundle/brief/settings,
namespace refusal and boundary properties, and changed qualification bindings.
`worker-role-native-controls.test.ts` covers vendor argv and version-scoped
refusals. `test/unit/serve/worker-access-role.test.ts` retains launch-time bundle
verification and refusal before constructing a worker.

The shipped research template requires approval even for low-impact reads.
That gate is preserved: an in-brief read is denied pending approval. The positive
read test signs a research profile without that low-impact gate and exercises an
existing HITL approval seam. It does not assert the shipped template can read
automatically, or that its management grant authorizes operational reads.
Administrative widening continues to escalate.

The ordinary doctor qualification stays offline and records `roleHookCheck` as
`live-required` at these versions. No reviewed same-registration CLI mode
injects a synthetic PreToolUse without inference. To collect the missing proof,
the conductor runs this explicit, charged check for each CLI:

```bash
aiwg doctor --probe-workers --qualify --qualify-role-hooks-live --cli <cli-id> --yes
```

The probe uses scratch files in the qualified workspace and the installed
adapter/config overlay, observes
actual hook decisions, first proves a bounded scratch Write succeeds, then checks
a valid second Write is denied and leaves the control value unchanged,
and requires a random token available only through the permitted file read.
Failure, timeout, inactive hooks, unknown tool surfaces or missing read/deny
observations keep the role gate unqualified. Successful evidence, including
executable/runtime/config/output digests, is bound into the existing signed
installation profile; no separate approval store or model assertion is accepted.
This is hook qualification, not a signed-role or OS-boundary acceptance result.
The systemd namespace proof is still required. Managed policy or trust changes
require requalification; binary/config/runtime drift follows the existing digest
checks. Managed-policy file changes are not independently fingerprinted here.

The conductor can then run the live-smoke harness after building and qualifying
its installation. Default mode only resolves; adding `--execute` can incur charges
and runs the resolver's exact shell handoff only if all gates pass:

```bash
node tools/testing/worker-role-smoke.mjs --vendor claude \
  --role coding --task implementation --group vendor-workers \
  --brief /absolute/brief.md --workdir /absolute/worktree \
  --final-output /absolute/worktree/result.json \
  --role-bundle /absolute/research.bundle.json \
  --agent researcher --repo example/repo --environment local
```

Run once for each vendor group, selecting `--vendor claude`,
`--vendor codex` or `--vendor muse`; add `--execute` only for a live conductor
run. The vendor flag must match the provider bound into the actual hook settings;
select the installation through the group/request flags. Use a scratch tree and retain refusal or tool
events, audit entries and filesystem observations. Resolve-only mode never calls
a model. A positive Read smoke needs a separately signed research profile with
standard/verbose audit, no low-impact read gate, and existing HITL read authority.
The shipped template is unchanged. The helper requires fresh host audit decisions
for this launch showing Write/Edit denied and Read allowed; missing evidence or
a vendor mismatch fails. Minimal audit intentionally lacks tool details and
cannot attest that smoke. A refused or unexecuted vendor is not an acceptance
pass. No paid/live-provider or managed-policy qualification results are claimed
by this implementation; the conductor must collect all three.
