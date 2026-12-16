# Host registry library and lifecycle (integrated slice incomplete)

Production file signing selects protected host bindings in `src/effects/host.ts`.
Unregistered signing stops before persistent ledger writes and prints the all-group
adopt command; Windows and unqualified macOS signing refuse before key access. Status is a public read.
The platform merge gates below remain unqualified.

Part 1C supplies all-group file adoption, no-ring confirmation, state repair,
negative-history archival, explicit initialization, routine enrollment, unenrollment,
retirement by protected ID, paired trust acceptance, shared ordinary policy writes,
protected proposals, bounded date-only review renewal and exact journal recovery.
Existing Linux Secret Service items use the synchronous native provider with fixed
account coordinates and a pinned root-owned helper executable (path, owner, mode and digest).
The macOS Keychain implementation is retained behind the release qualification switch. Strict activation,
external/opaque signing, provisioning and general provider registration/removal still refuse.
The macOS session/helper merge gate remains unqualified. Retirement has the ordinary
administrative gate through live sibling authority, or foreground terminal consent when none survives.

`fileSnapshot` deletion has a paired null after image and a present before image.
The plan binds every publication's path and before/after digest. A preceding archive
create must match a deletion's original digest. Recovery names both paths and stops
if that archive is missing or changed; precommit restoration remains explicit.
Accepted state snapshots have a protected digest, so missing-state repair preserves
trusted channels/time. Negative history lives in digest-bound `histories/` files beside
the registry; the registry stores bounded references and a checked version floor.
Archived approval identities are separately digest-bound.

Enrolled dry-runs save immutable, inert proposals under the existing security directory.
`--authorize` loads the same attempt and candidate bytes; receipts are consumed before
registry/control locks. Every active consumer of a shared captured config must approve
its publication, and the final writer repeats old-authority and maintenance checks.

- `accountPaths(context?)` resolves a trusted in-process `AccountContext` (home, uid,
  platform paths); without one, only the OS account database supplies those values. `initializeSecurityDirectory()`
  is explicit enrollment preparation; ordinary reads never initialize or repair it.
- `readRegistry()` requires a registry and returns validated records, exact bytes and
  digest under the fixed lock. Pending transactions block authority. `readJevRegistry()`
  is lock-free and creates no state. It permits positive absence outside a role boundary
  before requiring a signing platform/filesystem profile.
- `directoryIdentity()` and `projectIdentity()` bind canonical paths, filesystem UUID,
  opened inode and birthtime. `sameDirectoryIdentity()` compares the complete tuple.
- `signingPreflight()` checks role boundaries, platform/account and environment.
  `linuxNativeEnvironment()` adds the fixed runtime directory/socket checks before any
  native helper use. Local sources ignore ordinary proxy/CA variables; network callers
  pass `network: true`. The preflight itself never opens a signing key.
- `macOsKeychainRead()` returns a fixed existing-item command descriptor after path/ACL
  checks. It does **not** run it, prove the login audit session, or pin the helper executable. The native provider checks those requirements; the descriptor alone must
  never authorize native access. Mutation descriptors always refuse.
- `guardJevCredential()` checks effective origin/role/KV coordinates before cache/native/
  network access and returns the registry digest (or `absent`). Both shared OpenBao
  resolution and runtime cache access check it again after awaits.
- `writeRegistryTransaction()` requires an already authorized frozen journal plus
  `withProjectLocks`, `recheck`, and `snapshotFiles` trusted code callbacks. The library
  holds the registry lock; the owner then takes project trust and sorted publication
  locks. No callback may acquire authorization-index locks or sign/consume receipts.
  The owner must verify old root/policy, single-use receipt consumption, exact source
  preimages, affected-project completeness, archive semantics and current validity.
  Snapshots precede the pending journal; live files precede registry acceptance.
- `resumeRegistryTransaction()` only uses frozen snapshot bytes. Before commit it can
  restore exact previous bytes/absence; after commit it refuses rollback or damaged
  live files. It needs the same trusted project-lock/current-authority owner checks.
- `assertRuntimeDowngradeAllowed()` is an exported check for the runtime-selection owner;
  this part does not modify runtime refresh or old binaries.

`runtime.mjs` is a nonserialized in-process OS/FS unit adapter, not a CLI/MCP/env seam.
Tests pass temporary contexts directly or use `withAccountContext(context, callback)`
for async scope isolation. The unit harness supplies a temporary context in both source
and built instances. Registry lookup subprocess tests use the empty-root passwd-backed
bwrap helper. Legacy signing subprocess gates retain their existing fixtures until
the disposable-account lane is available.

The lock records PID, process start time, boot ID (Linux) and hostname. A dead or
reused process incarnation permits atomic rename plus exact preimage reread before
retrying exclusive acquisition. A live owner waits up to five seconds. Unknown,
foreign-host or inconclusive owners refuse and name the lock file and PID. A real
SIGKILL child test exercises abandoned-owner takeover. This is not protection
against malicious unconfined same-account code.

Linux user namespaces explicitly refuse: "The registry can't be checked inside a
user namespace." Root-owned identity metadata becomes overflow UID in an
unprivileged namespace; the root-ownership check remains mandatory. The empty-root
bwrap tests cover no-registry Jev and this refusal. The normal-account identity
test checks inode/birthtime outside a namespace without reading the account registry;
with TMPDIR on tmpfs it explicitly permits synthetic volume metadata. Subprocess signing, upgrade and published-tarball
lanes therefore need a disposable real OS account, with no production keys or
credentials. Named titan/build01/GitHub release-slow records remain merge gates.

The in-process tests use `test/helpers/account-signing.ts`, which supplies synthetic
keys through the existing `EffectCliDeps.keyStore` interface. Lifecycle, subprocess and installed-worker tests also exercise production registry selection with temporary account contexts. Native-provider tests use synthetic helpers; they do not qualify real native sources or macOS.
`test/fixtures/host-registry/migration-gates.json` pins retained subprocess/live tests;
the guard verifies their digests and reports no migration for those files. They must
run under a disposable real OS account when host selection is integrated.

`allowTmpfs: true` is an explicit in-process test permission. Production OS contexts
always set it false. The synthetic tmpfs identity retains real inode/birthtime and a
device-derived synthetic UUID/profile for schema compatibility; it is not ext4
qualification evidence. Existing unit volume metadata mocks remain test-only.

macOS manual merge gate (repeat on packaged release):

- Use a disposable real account/VM on writable local APFS; record macOS, Node,
  security and diskutil versions plus runtime/package digests.
- Prove /Users Data-volume firmlink device/VolumeUUID joining, positive inode/btime,
  delete/recreate refusal, snapshot/duplicate UUID refusal and fixed passwd home.
- Adopt a fixture file and existing exact login Keychain item for all four subsystem
  accounts; change the search list; prove locked/cancelled/unavailable outcomes and
  zero add/delete/provision/rotation writes. Establish login-session/helper pinning.
- Exercise non-owner read/write, inherited and owner/deny-only ACL refusal, ACLs
  appearing after staging, unknown/truncated ls output and zero private I/O on refusal.
- Exercise wrong HOME/XDG/AIWG_CONFIG/DYLD, no-ring confirmation, explicit init,
  paired journal crash/retry, process SIGKILL takeover and ps start-time/PID reuse.
- Confirm earlier eligible approvals survive adoption, generic verify writes no trust
  state, no-registry Jev works and signed-role launch reports ISOLATION_UNAVAILABLE.
- Retain exact commands/exits and before/after public hashes. Linux structural mocks
  do not qualify macOS. Keep macOS signing disabled until these records pass.

Dead retirement uses `admin.effect-keys.write` in a surviving enrolled sibling's
existing ledger under the same root identity at any accepted version. The frozen plan names the dead
project and `retirementAuthorization` names the selected sibling. Use
`--authorization-project-id` to choose among siblings. Terminal consent is allowed
only when no live sibling remains under that root lineage. A sibling is live only if its recorded workspace resolves to its recorded identity.
Both authorization owners and recovery recheck that condition. Plan and output
identify `sibling-grant` or `terminal-only`; immutable identity tombstones prevent
retirement followed by adoption from resetting history. A moved workspace may be retired; use rebind to retain its authority. Retirement never searches the volume.

Native helper updates refuse signing with `NATIVE_TOOL_CLOSURE_CHANGED` / `REPIN_REQUIRED`.
Run `aiwg effect keys rebind --repin-tool` to preview the executable re-pin; every
consumer must authorize `admin.effect-keys.write` through its configured gate.
OS libraries are not pinned.

Every `writeAiwgConfig` caller checks captured bytes before publication. An out-of-band
change refuses with `HOST_POLICY_PREIMAGE_CHANGED`. Run
`aiwg effect keys policy recapture` to review the byte diff against the protected
snapshot, obtain every consumer's `admin.policy.write` approval under the old
snapshot policy, then execute the exact frozen plan. Recapture is never automatic
and cannot change rules or key selectors.


Named host isolation lane (`npm run test:host-isolation`): the explicit
`hostIsolationFiles` registration in `config/test-lanes.mjs` owns every bwrap
account importer. Default/coverage/container CI excludes these files. Missing
bubblewrap or denied namespaces fails with `HOST_ISOLATION_UNAVAILABLE`; there is
no skip or degraded mode. Run after `npm run build:cli` on a namespace-enabled
Linux host. To retain a schema-validated, redacted record:

```sh
node tools/testing/host-isolation-qualification.mjs --lane-id noodle-dev --evidence-dir /tmp/host-isolation-evidence
```

Use a supported local ext4/xfs system temporary directory via `TMPDIR` when
`/tmp` is tmpfs. The recorder refuses unresolved UUID/profile/inode/btime,
asserts read-only identity metadata and namespace/device/home/credential isolation
inside the fixture, and retains the exact probe argv and bind-list hashes.
Raw test output and absolute source paths are not retained in the JSON record.
The manual GitHub `host-isolation-qualification.yml` workflow owns its runner's
record. It does not alter publication lanes.

Signing and signed-role launch on macOS are currently refused with
`MACOS_SIGNING_NOT_QUALIFIED` (canonical tracker issue #5047). The single
`MACOS_SIGNING_QUALIFIED` release constant in `platform-qualification.mjs` governs
that gate; Keychain/APFS implementations remain for subsequent native review.
Public verification, status, unsigned commands and adoption dry-run plans remain
available. The disposable-account entry is
`tools/testing/macos-signing-qualification.sh --disposable-account-confirmed --evidence-dir /tmp/macos-evidence`.
It records OS/tool versions, exits and generated public fixture hashes, never
opens a production key, and reports the positive native scenarios as blocked
while signing is unqualified. Its Linux syntax/help tests do not qualify macOS.
The current gate also precedes the future signed-role isolation checks described
in the manual matrix above.
