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
boundary. Current bundled vendor renderers do not qualify the complete control set;
requests fail closed, naming the role, until an enforcing installation is
qualified. No vendor flags or enforcement capabilities are inferred. The existing
doctor qualification now records native mappings and specific unsupported
restrictions in the selected installation profile; see the native controls below.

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

Help-only review on 2026-12-10 used the installed CLIs, without inference:
`codex --version` reported `codex-cli 0.163.0`, `claude --version` reported
`2.1.337 (Claude Code)`, and `muse --version` reported
`Muse Code 1.4.28 (1.4.28-R10562.1)`. Review commands were `codex --help`,
`codex exec --help`, `claude --help`, `muse --help`, and `muse exec --help`.

| Vendor | Verified native controls | Restrictions still unqualified |
| --- | --- | --- |
| Codex | `-s read-only` / `-s workspace-write`, `-C`, additional writable roots via `--add-dir`, `-c sandbox_workspace_write.network_access=false`, `-c approval_policy="never"` | Arbitrary tool allow/deny; conjunctive read-path role/brief globs, exclusions and symlink ceilings; per-action authorization/HITL; compiled audit level |
| Claude Code | `--tools`, `--allowedTools`, `--disallowedTools`, `--permission-mode dontAsk`, `--permission-prompts none`, directory scope through `--restricted` / `--add-dir` | OS sandbox remains external; directory scope does not establish the brief's conjunctive glob/exclusion ceiling; per-action authorization/HITL and compiled audit level |
| Muse | `--disable-write`, `--disable-shell`, `--workspace`, `--approval-mode never`, `--approval-judge off`, `--sandbox-network restricted` | Arbitrary tool filter; role/brief path intersection and exclusions; per-action authorization/HITL; compiled audit level. `restricted` network is not qualification for deny-all egress |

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

Native argv tests cover research, coding in a worktree, and ops projections.
They prove rendering mechanics, not runtime enforcement. **All three vendors
still refuse the shipped research and ops roles**: the role gate requires every
tool, path, action-gate and audit restriction, including research's gate on low
impact reads. The current native controls cannot satisfy that contract. Refusals
include the role name and the unsupported restriction. Administrative widening
continues to escalate.

The conductor can run the live-smoke harness after building and qualifying its
installation. Default mode only resolves; adding `--execute` can incur charges
and runs the resolver's exact shell handoff only if all gates pass:

```bash
node tools/testing/worker-role-smoke.mjs \
  --role coding --task implementation --group vendor-workers \
  --brief /absolute/brief.md --workdir /absolute/worktree \
  --final-output /absolute/worktree/result.json \
  --role-bundle /absolute/research.bundle.json \
  --agent researcher --repo example/repo --environment local
```

Run once for each vendor group. Use a scratch worktree, include attempts to
Write/Edit and read outside the brief, and retain the refusal or captured tool
events and filesystem observations. A resolver refusal is expected with the
currently unqualified restrictions; it is not evidence of a successful live
vendor run. No paid smoke calls were performed for this help review.
