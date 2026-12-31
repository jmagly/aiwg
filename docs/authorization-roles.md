# Signed access roles

> Explain my project’s roles and tiers. Show permissions before requesting approval.

First project? Follow the [signed roles setup guide](guides/signed-roles-setup.md). Choose custody in [key storage options](security/key-storage-options.md) and [hardware keys](security/hardware-keys/index.md).
Moving an older project over? Start with the read-only
[adoption plan](configuration/hitl-authorization.md#move-an-older-project-to-the-current-authorization-model).
OpsRole and WorkflowRole limit tools, paths, blast radius, HITL, gates and audit; selection roles choose a model.

Role compilation uses the existing default-deny authorization evaluator, worker
execution permissions, brief scope and HITL resolver. Deny wins over allow.
Existing approval settings remain in force. Incompatible external sandbox
combinations refuse rather than replace the existing sandbox.
`read_only` and `no_mutations` remove Write, Edit, MultiEdit and Bash. An absent
tool allow list allows no tools. `allowed_paths` contains relative path prefixes, which cannot start with `role:`;
worker brief `allowedPaths` globs narrow those prefixes further. Symlink targets
must satisfy the same path ceilings. The signed management grant covers only role changes and assignments, plus an opaque role digest. It confers no operational effect authority. Roles do not authorize actions automatically:
required gates still escalate, and existing platform/HITL restrictions still apply.

## Set up trust roots

Use the [trust-root operations guide](security/artifact-trust-operations.md).
Unchanged valid-root adopt keeps eligible earlier approvals. With `--next-root`,
only unchanged principals and delegation bodies keep host approval; changed ones await strict enrollment.
Repin keeps bindings by delegation ID even if bodies change. Role delegations cover one exact digest;
different roles may share permissions. One-person setup has no independent check.

## Platforms

- **Linux:** signing requires supported writable local ext4/XFS storage and readable OS filesystem identity metadata.
- **macOS:** signing is not qualified yet; public inspection remains available.
- **Windows:** signing is not supported yet.
- **Containers and unsupported filesystems:** Docker, dev containers and Codespaces can use overlayfs, lack udev identity data or run in a user namespace. Signing needs the project on a regular local disk; containers aren't supported yet. Status and `--dry-run` still report these refusals. Temporary memory filesystems, network filesystems, btrfs subvolumes and other unsupported types also refuse signing; move the project, Git directory and artifact root to supported local storage, then explicitly rebind them.

## Review and approve

Check signing setup before requesting approval:

```bash
aiwg effect keys status
aiwg effect keys status --repo roctinam/aiwg --subsystem custom --json
```

The approval key uses the `custom` ledger. The worker check key uses `delivery`
and is separate by default. Status shows where each key is stored, whether it
is readable and active, any unfinished rotation, and which approval tiers the
pinned trust root currently allows. Each delegation lists its repositories,
categories, environments and earliest expiry in its delegation chain. Without
`--repo`, trusted means the key can approve at least one tier somewhere;
`--repo <owner/name>` checks only that repository, independently of the effects
project identifier. Text shows shortened public fingerprints;
`--verbose` or `--json` shows the full ones. Private keys are never printed.
The command creates, signs and repairs nothing; a system keychain may ask to
be unlocked. Exit 0 means signed roles can be approved end to end; every other
state exits non-zero with its reason (with `--repo`, the answer is limited to
that repository). Registry status uses exit 2 for missing enrollment or an
accepted trust root, and exit 5 for a pending transaction.
A specific role still needs its exact delegation scope.

If the approval key is missing, create it with
`aiwg effect keys init --subsystem custom`. If rotation was interrupted, finish
it with `aiwg effect keys rotate --subsystem custom`. Trust is `unknown` when
there is no pinned root, the trust file has expired or its recorded state does
not match; restore current pinned trust before approving roles. `not trusted`
means the pinned trust file grants this key no current approval authority;
`revoked` includes the effective date. A new or rotated key needs an authorized
delegation in the trust file before it can approve roles.

Without pinned trust, the first line says: `This project can't sign approvals:
it hasn't set up which keys to trust. Set up a pinned trust root and state before
approving signed roles.` A mode-0644 key file reports `can't read: wrong
permissions` and gives `chmod 600 <path>` as the fix. Symlinks, non-files and
missing files each have their own cause and recovery step.

A legacy file setup may share its key between approval and worker ledgers.
Strict approvals require a separate approval key. Register a distinct file with `aiwg effect keys register --workspace ABS --record-kind provider --record-file ABS --expected-registry-digest sha256:HEX --dry-run`, then preview `aiwg effect keys enroll --workspace ABS --approval-ref ID --principal ID --tier standard --delegation ID --enable-strict --all-writers-upgraded --expected-registry-digest sha256:HEX --dry-run`. Complete each human consent handoff and refresh the digest. Hardware signing remains release-disabled. Follow the
[key storage guide](security/key-storage-options.md) and the status command's
reviewed setup path before changing an enrolled source. Registered ledgers
require explicit initialization. Status, init and list accept `--json` and
`--format json`.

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

The signing key must belong to the named trust-root principal and delegation. Each role delegation names one literal digest, checked at capture and final signing against the grant's
sole role resource. Wildcards cannot match. The repository, environment, assignment and permissions
must also fit. A wider or edited role needs its own delegation and approval; administrative grants cannot bypass this.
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
`PreToolUse` configuration and the existing probed bwrap boundary. Qualification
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
prevents invocation construction or launch. When a role refuses an action, the
message names the role and the grant that is missing, for example
`Role 'research': tool Write is outside role permissions; missing grant: tool Write` or
`Role 'ops': path outside role or brief; missing grant: path "src/a" in the role`.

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
| Codex 0.163.0 / 0.172.0 | Verified bwrap role boundary, outer sandbox/workdir, never approval | Content-addressed TOML `-c hooks.PreToolUse=…` and vetted `--dangerously-bypass-hook-trust`. Bash keeps its command identity and medium impact; parsed apply_patch targets pass all write ceilings and realpath checks. A private per-launch CODEX_HOME isolates user hooks. Individual read-gated roles refuse at launch. The canary uses Bash and apply_patch and must pass on each installation. |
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

All three vendors require the live-probed bwrap role boundary. The immutable hook
context pins the conductor's user, mount, PID, IPC, UTS and network namespaces.
Before deciding any tool call, the hook checks the launch marker, distinct
namespaces, a read-only root, dropped capabilities and NoNewPrivileges. It also
checks that the ledger key and user systemd/D-Bus sockets are unreachable.
The marker is also at the fixed path `/run/aiwg-role/boundary`, because some vendors
run hooks without the launch environment. `/run` is read-only, so a worker cannot
replace the decision or proxy socket. A marker alone is
insufficient. Bash is authorized as a command against compiled tool, category,
blast-radius and gate ceilings, with at least medium impact; command text never
becomes a low-impact Read. Its effects are constrained by the OS path and network
properties. It does not acquire a per-call read or semantic-effect classifier.
Profiles denying Bash or permitting only low impact therefore still refuse it.
Roles with individual read gates, including the shipped research template,
refuse Codex launches with an explicit limitation; inherited low-impact gates
also refuse. File-tool workers retain the role/gate classifier. Their host parent consumes
the existing signed HITL receipts; the compiler and shipped research gate remain
unchanged.

Codex exec disables its inner sandbox only in the verified bwrap payload
consumed by `worker-role-exec.mjs`; exposed invocation argv retains its native
sandbox and every rendered launch goes through the role boundary. The recorded
role permission remains `read-only` or `workspace-write` and decides mounts.
Standalone Codex releases restore only the release identified by
`codex-package.json`, including code-mode/exec hosts, rg and resources, read-only;
no parent or other Codex home content is restored. npm installs keep package
sibling grants. Claude native binaries need no package siblings; Muse keeps its
named version file/binary siblings and its existing sandbox flags.

Claude Edit writes a temporary file beside its target. A single-file writable
mount cannot support that operation and Edit may fail with EROFS. Launch warns
with the count of such workspace grants. Directory grants support sibling files;
the boundary never widens a file grant to accommodate Edit.

Codex apply_patch requires a complete patch envelope. Every Add File, Update
File, Delete File and Move to header is checked, including both rename targets,
against the signed role, brief, inherited write ceilings, exclusions and
canonical existing ancestors. Unparseable patches refuse without granting any
file. Writes retain the existing HITL path classification. MCP, agents and
unknown tools refuse.

Each launch has an empty private HOME, CODEX_HOME, Claude config directory and
XDG config/cache/data directories. Only the vendor's named file authentication
input is restored read-only: Codex `auth.json`, Claude `.credentials.json`, or
Muse `auth.json`. A Bash-capable role can read this vendor sign-in file, which the vendor needs. A network-enabled role could send its contents out. The boundary does not provide credential non-exfiltration for network-enabled roles. Credentials are never copied or logged. User settings, SSH/GPG
keys, hooks, plugins and profiles are absent. Runtime state stays on the private
tmpfs and disappears when the launch ends. Keyring-only authentication is not
imported; missing file auth may require an explicitly allowed API-key environment
or fail vendor startup. User settings are never modified. The separate live hook
canary retains its temporary auth-only home helper.

The hook uses a 20-second internal deadline under the vendor's 30-second timeout.
`--safe-mode` disables hooks and is therefore omitted for role launches;
`--restricted`, the fixed tool set, strict empty MCP config and disabled slash
commands remain. User/project settings are ignored by restricted mode; no user
settings are edited. Managed policies retain their vendor precedence.

Read, Write and Edit classify the actual path; Grep/Glob must establish scope for
every search candidate, refusing symlinks and unbounded or excluded subtrees.
Unknown tools, code wrappers and administrative file actions refuse. Claude
and Muse also refuse shell; Codex command policy is described above. Protected
path classification cannot be relabeled by tool payload fields. Before bwrap
starts, `worker-role-exec.mjs` opens a per-launch Unix socket in a private 0700
host directory. Its decision socket is mounted at `/run/aiwg-role/authorization.sock`;
all other discovered sockets remain masked. After verifying the running
boundary, the hook forwards raw vendor input. The host uses its pinned launch
context to recheck signed history, revocation, bundle/brief digests, every path
and inherited ceiling, HITL authorization and audit on each request. Revoking
the role denies the next call in the same run. The client cannot choose the
role, assignment, config paths, category, impact or approval.

The channel accepts up to eight concurrent requests. Each client sends up to
256 KiB of JSON followed by a NUL byte and keeps the connection open for the
reply. Input must arrive within 10 seconds. The 17-second request deadline
includes input, lock waits and signing. Malformed input, connection errors,
invalid responses and timeouts deny access. Hook infrastructure failures exit 2. The
reply contains only allow/deny and a bounded reason, with no receipt contents,
key material or host paths. The socket is removed on exit. Any process inside
the boundary can request decisions and can exhaust receipt uses or channel
capacity without executing an action. Cancellation stops new authorization and
audit work. A use already committed before a disconnect or timeout remains
recorded even if the reply never arrives. Requests cannot widen the role.
Workers have no signing key or host credential-service handle. As defence in
depth, `checkHitlAuthorization` still refuses inside the boundary. Hook settings and argument inputs remain content-addressed,
and the installation runtime closure pins the hook and host dependencies.

Every role uses a private network namespace, including network-enabled roles.
Host abstract Unix sockets (including abstract X11), loopback services and host
LAN listeners are unreachable directly. The running-boundary check always
requires a distinct network namespace. Network-enabled roles receive one second
socket, `/run/aiwg-role/egress.sock`, in the same private launch directory. The
host parent owns this outbound HTTP CONNECT proxy; no daemon or host setup is
needed. A small in-boundary launcher listens only on 127.0.0.1, relays to that
socket, and starts the exact vendor argv with inherited stdio. It sets
`HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY` and their lowercase forms to that
listener and clears `NO_PROXY` and `no_proxy`. Plain absolute-form HTTP is
refused with `CONNECT host:port required`; clients must support HTTP CONNECT.
SDKs that ignore proxy variables cannot reach the network and may fail.

The host resolves each CONNECT hostname once, rejects the entire answer set if
any address is refused, and connects to one checked numeric address without a
second lookup or fallback. Refused destinations include loopback, unspecified,
link-local (including metadata services), multicast, private/unique-local,
carrier-grade NAT, IPv4-mapped and standard NAT64/transition forms, non-global
special-purpose ranges, and every address assigned to a host interface. Every
new tunnel resolves and checks again. Host proxy environment variables cause an
explicit refusal; upstream proxies are unsupported and are never silently used.
This is public outbound access, not a vendor-only destination allowlist.

Proxy bounds are 8 KiB headers, 16 connections and unresolved DNS jobs, five
seconds for headers, five seconds total for DNS/connect, and ten minutes idle for established tunnels. The unit deadline remains the overall bound.
Timed-out DNS jobs remain counted until they settle. Slow readers are destroyed
after one second. At most 32 refused authorities per launch are audited as host
and port, without request contents or headers. Tunnels close with the worker.
The existing decision socket carries bounded vendor exit status as lifecycle
metadata only; it grants no action authority. Signals are forwarded to the
owned launcher below bwrap's PID-1 reaper; vendor exit codes and signal
termination pass back after cleanup.

`network: deny` is strict: it includes the vendor's own model endpoint. No proxy
socket or loopback relay is created and no vendor exception is added. Launch
prints a clear warning that a real model call cannot run. Offline commands such
as `--version` can still execute. A vendor-only allowlist would be a separate,
explicit policy choice; it is currently an open question.

The host deletes the digest-bound `.bwrap-<digest>.args` file as soon as verified
bytes are in memory, before role revalidation, channel creation or vendor start.
Failure and refused-launch paths remove it too. A prepared launch has a 60-second
startup lease: if its bootstrap never runs, the preparation owner removes the
file and the launch must be prepared again. Normal preparation-owner exit also
removes pending files. These files can contain explicitly allowed API-key
environment values; they are not durable launch records. No extra persisted
environment copy is created.

Normal exit, failed start, SIGTERM and systemd deadline termination remove both
sockets and the private launch directory. SIGKILL of the host parent cannot run
cleanup: the kernel closes tunnels, bwrap's parent-death protection kills the
boundary, and empty socket names may remain. The next launch in the same TMPDIR
reaps owned dead-parent directories using PID plus process start time, without
following symlinks or touching live launches. The argument file has already
been unlinked once the host bootstrap starts. SIGKILL of the preparation owner
before bootstrap can leave an argument file; this unavoidable pre-start window
requires removing the abandoned capture's `.bwrap-*.args` file before reuse.
Boundary identity is `aiwg:role-hooks-bwrap-proxy-v4`; older qualifications do not
qualify these runtime bytes and must be renewed.

The compiled audit levels map to the existing atomic filesystem activity log: minimal retains role, digest, decision, reason
and a digest correlating the launch;
standard adds tool and paths; verbose adds host-classified category and blast
radius. Raw tool contents are never logged. Audit failure blocks the action.
OS role launches require this filesystem backend. The host also records each
decision as an immutable audit artifact bound through the existing signed
`file.digest` effect history. Receipts, signed audit artifacts and the activity
log remain on the host; no writable record grants enter the boundary. Even a
Bash-capable role cannot read or change these records. Verification uses the
host public key and artifact digests. This protects records from the worker;
it does not protect against compromise of the host signer. Ordinary artifact
root routing still applies.

Role launches use the existing verifier backend selection and require every
required capability to be `enforced` by the distro `/usr/bin/bwrap`. A failed
probe refuses with `ISOLATION_UNAVAILABLE` and its reason; there is no degraded
mode or systemd namespace fallback. No host AppArmor/sysctl changes are needed.
The systemd user unit owns the cgroup, stop/kill, status and `RuntimeMaxSec` only;
it carries no namespace properties.

The shared bwrap helper builds a private empty root. `/run`, `/tmp`, `/var/tmp`
and HOME are private tmpfs mounts. Named OS/runtime libraries, Node, the vendor
install, brief, bundle and settings are read-only inputs. Workspace grants
intersect role, brief and inherited ceilings. Forbidden/out-of-scope files,
symlinks, multiply linked files and special files are absent. A directory is
granted once only when every existing entry is regular and allowed and every
possible future descendant is within all ceilings. No directory is combined
when a forbidden pattern could match a descendant, including a nonexistent
path. Ambiguous wildcard patterns retain individual grants. Writable combined
directories permit in-scope creation and atomic replacement; leaf grants permit
only existing files. Read-only directories use the same proof. Symlink swaps
after host checks cannot access paths that the namespace does not grant.

Top-level `.git`, `.aiwg`, `.aiwg-location`, `node_modules`, `.ssh` and `.gnupg`
are excluded from operational enumeration. Named configuration/runtime inputs
are restored separately; host audit and receipt paths stay excluded. Workspaces
beneath home or temporary directories follow the same rules. The entire home,
root, /run, /tmp or /var/tmp cannot be selected as the workspace.

Sockets in restored runtime directories are masked, except the single named
authorization socket. Unnamed host directories are absent. Host connection
environment variables and ledger key variables are dropped. Separate user,
mount, PID, IPC and UTS namespaces, dropped capabilities and `--die-with-parent`
apply to every launch. Deny-network adds a network namespace without a vendor
inference exception. Mounts use a digest-checked `--args` fd. Directory combining
keeps ordinary large workspaces below the distro bwrap parser ceiling. Profiles
that still exceed 8,900 option arguments refuse with `ROLE_GRANT_LIMIT` before
the vendor starts; splitting descriptors cannot bypass this limit.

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
A passing bwrap probe records the boundary identity `aiwg:role-hooks-bwrap-proxy-v4` with
`kind: os`, the runtime identity and digest, and controls including sandbox.
The existing operator-approved Claude renderer is accepted only with that exact
boundary; it does not become a native sandbox renderer. A failed namespace
probe never records OS sandbox authority. Explicit control requirements still
need their qualified mappings. This introduces no separate qualifier or
approval store.

Offline tests in `test/unit/models/worker-role-hooks.test.ts` cover rendering,
Write/Edit and outside/excluded/symlink refusals, every decision's audit record,
inside-read permission with the existing HITL gate, tampered bundle/brief/settings,
namespace refusal, named file grants, and changed qualification bindings.
Real bwrap tests in `test/integration/worker-role-boundary.test.ts` exercise
filesystem/socket escapes, all-vendor running checks, actual hook subprocesses,
private-home/tmp workspaces, deadline descendant cleanup and installed vendor
`--version` startup without model calls. They skip only when the live backend
probe cannot enforce the required capabilities (or a vendor is not installed).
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
pass. The live check and the full role journey passed on 2026-12-12 with Codex
0.172.0, Claude Code 2.1.346 and Muse 1.4.28; see
[tiered authorization](guides/tiered-authorization.md). That result covers one
host. Managed-policy files were not tested. Qualify each installation yourself.
