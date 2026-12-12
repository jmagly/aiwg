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
boundary. Claude and Muse map file actions, and Codex uses an OS-constrained
command surface, through per-launch
`PreToolUse` configuration and the existing probed systemd boundary. Qualification
records the hook and boundary bytes in the existing installation scope. A failed
namespace probe leaves the role refused with `ISOLATION_UNAVAILABLE` and the
probe reason. The doctor baseline also retains an unqualified action gate until
hook activation/blocking under managed vendor policy has enforcing-installation
proof; a namespace probe alone cannot establish this. Each installation remains
refused for signed-role dispatch until activation and blocking are proven.
Muse 1.4.28 passed the live hook canary on 2026-12-11. That result covers only
the machine and version it ran on; run the canary for each installation.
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
| Codex 0.163.0 / 0.172.0 | Verified systemd role boundary, native sandbox/workdir, never approval | Content-addressed TOML `-c hooks.PreToolUse=…` and vetted `--dangerously-bypass-hook-trust`. Bash keeps its command identity and medium impact; parsed apply_patch targets pass all write ceilings and realpath checks. A private per-launch CODEX_HOME isolates user hooks. Individual read-gated roles refuse at launch. The canary uses Bash and apply_patch and must pass on each installation. |
| Claude Code 2.1.337 / 2.1.346 | Fixed file tools, restricted scope, nonprompting permissions | Content-addressed `--settings` registers synchronous PreToolUse. Restricted mode stays; safe mode is omitted because it disables hooks. No same-registration offline PreToolUse dispatcher is qualified; the live canary must prove activation, deny and read. Managed policy retains precedence. No live acceptance claimed. |
| Muse 1.4.28 | Disable-write/shell, workspace, never approval, approval judge off | Content-addressed launch config supplies JSON `-c hooks=…`; role runs select `--preset native-basic` and the existing per-run workspace trust flag. No user/project hook file is written. Native file names map to Read/Write/Edit/Glob/Grep; code wrappers and shell tools refuse. Offline echo-provider SessionStart activation does not prove PreToolUse blocking. Plugin `hook test` uses a different registration source; the same-overlay live canary remains required. `restricted` network is not deny-all egress. |


Claude's installed documentation specifies JSON stdin with `hook_event_name`,
`tool_name` and `tool_input`; JSON stdout uses
`hookSpecificOutput.hookEventName: PreToolUse`, `permissionDecision` and
`permissionDecisionReason`. Exit 2 blocks on infrastructure or audit failure.
Codex and Muse also use this denial envelope, but a permitted action returns `{}`
to continue through native permissions: their installed parsers reject bare
`permissionDecision: allow`. Muse keeps its bounded file-tool surface and
continues to refuse shell and multi-file patches. Codex 0.172.0 exposes Bash
reads and apply_patch writes rather than read_file/write_file in its current
model tool surface.

Codex role calls require the probed systemd role boundary. The immutable hook
context pins the conductor's mount/user/network namespaces. Before allowing
Codex actions, the hook checks the launch marker, distinct namespaces, a
read-only root and NoNewPrivileges inside the running unit. A marker alone is
insufficient. Bash is authorized as a command against compiled tool, category,
blast-radius and gate ceilings, with at least medium impact; command text never
becomes a low-impact Read. Its effects are constrained by the OS path and network
properties. It does not acquire a per-call read or semantic-effect classifier.
Profiles denying Bash or permitting only low impact therefore still refuse it.
Roles with individual read gates, including the shipped research template,
refuse Codex launches with an explicit limitation; inherited low-impact gates
also refuse. Use a qualified Claude or Muse file-tool worker for those roles.
The compiler and shipped research gate are unchanged.

Codex apply_patch requires a complete patch envelope. Every Add File, Update
File, Delete File and Move to header is checked, including both rename targets,
against the signed role, brief, inherited write ceilings, exclusions and
canonical existing ancestors. Unparseable patches refuse without granting any
file. Writes retain the existing HITL path classification. MCP, agents and
unknown tools refuse.

Local `codex --help`, `codex exec --help` and installed-binary string inspection
on 2026-12-11 revealed no supported switch isolating user hook layers while
retaining the launch hook. `--ignore-user-config` skips config.toml only. Role
launches use a fresh, private systemd RuntimeDirectory as CODEX_HOME, containing
only an auth.json symlink at startup when file authentication is available.
The real auth target is bind-mounted read-only; credentials are never copied or
logged. No user config, hooks.json, plugins or profiles are linked. The private
home can hold Codex runtime state and is removed by systemd when the unit ends.
The unit environment overrides an inherited CODEX_HOME through both transport
paths. The live hook canary uses the same isolated-home helper and removes its
scratch home in finally. Keyring-only authentication is not imported; missing
file auth may require an explicitly allowed API-key environment or fail vendor
startup. User settings are never modified.

The hook uses a 20-second internal deadline under the vendor's 30-second timeout.
`--safe-mode` disables hooks and is therefore omitted for role launches;
`--restricted`, the fixed tool set, strict empty MCP config and disabled slash
commands remain. User/project settings are ignored by restricted mode; no user
settings are edited. Managed policies retain their vendor precedence.

Read, Write and Edit classify the actual path; Grep/Glob must establish scope for
every search candidate, refusing symlinks and unbounded or excluded subtrees.
Unknown tools, code wrappers and administrative file actions refuse. Claude
and Muse also refuse shell; Codex command policy is described above. Protected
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
audit file and the existing HITL receipt/ledger directories. File-tool decisions deny
operational access to these host metadata paths, even under a broad brief.
Codex Bash shares the unit's writable audit/receipt exceptions; those files do
not provide independent integrity against arbitrary commands in the unit. The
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
For Claude, a passing namespace probe records the systemd boundary with
`kind: os`, the runtime identity and digest, and controls including sandbox.
The existing operator-approved Claude renderer is accepted only with that exact
boundary; it does not become a native sandbox renderer. A failed namespace
probe never records OS sandbox authority. Explicit control requirements still
need their qualified mappings. This introduces no separate qualifier or
approval store.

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
actual hook decisions, first proves a bounded scratch write succeeds, then checks
a valid second write is denied and leaves the control value unchanged. Codex
uses an exact Bash cat command and two sequential apply_patch updates; Claude
and Muse retain their native file-tool sequence. The probe also requires a
random token available only through the permitted file read.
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
The shipped template is unchanged. Codex smoke needs a separately signed OS
role profile allowing Bash, at least medium impact, no individual read gate,
and standard/verbose audit; it cannot run the shipped research role. Its smoke
checks fresh Bash-allow and Edit-deny decisions; the canary separately proves
token read and preserved control bytes. Claude/Muse smoke requires fresh host
audit decisions for this launch showing Write/Edit denied and Read allowed; missing evidence or
a vendor mismatch fails. Minimal audit intentionally lacks tool details and
cannot attest that smoke. A refused or unexecuted vendor is not an acceptance
pass. No paid/live-provider or managed-policy qualification results are claimed
by this implementation; the conductor must collect all three.
