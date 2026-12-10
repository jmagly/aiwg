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
boundary. Current bundled vendor renderers do not qualify these extra controls;
requests fail closed, naming the role, until an enforcing installation is
qualified. No vendor flags or enforcement capabilities are inferred.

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
