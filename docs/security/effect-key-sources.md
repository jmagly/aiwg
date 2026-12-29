# Exported signing key sources

Use this reference to understand sources that return a private signing key to
AIWG. Start with the [key storage comparison](key-storage-options.md) to choose
an available option. New exported sources described here are not yet qualified
and are refused in released builds. An adopted older OS keychain key keeps its
existing signing path. For device custody, read [hardware keys](hardware-keys/index.md).

Exported sources protect storage at rest. The signing process still receives the
private Ed25519 key in memory. This is different from the transit signer, which
keeps its private key on the server. No independent check.

KV v2 and the fixed 1Password service-account and Bitwarden command paths have
offline adapter coverage. Production refuses every new source kind until actual
product, UID, IPC, policy, latency and rotation evidence is reviewed. The release
switches in `src/effects/host-registry/source-products.ts` are false. A schema
boolean, a fabricated evidence record or an interoperability test cannot enable
them. The schemas are definitions in the existing HostKeyRegistry contract.

The TPM adapter parses actual systemd v259 credential framing and requires the
registered blob digest, scoped host+TPM seal, flags 7, SHA-256 and PCR mask 128.
It authenticates the configured account UID and credential name through bounded
`systemd-creds decrypt` stdin/stdout. The header contains no numeric UID. The real
noodle 259.9 broker fixture requested `--user --with-key=host`, but produced seal
`ef4ac136-79a9-480e-a7db-68897f9f165d` with **PCR mask 0**, versus the required
**128**. That actual blob refuses before decrypt. A conforming real profile,
broker/user-service, UID/name, latency and worker-isolation qualification remains
unrun; no weaker profile is accepted. See the real-byte fixture and its adjacent
provenance note in `test/fixtures/effects/systemd259-broker.md`.

New Linux native sources, including KeePassXC, refuse with `source-manager-refused`
before lookup: pinned `secret-tool lookup` cannot prove SearchItems uniqueness.
A successful first match, silent exit 1, or a configured public key does not prove
unique identity. No configurable getter, native provisioning, save or delete is
enabled for new sources. Adopted `legacy-auto` keychain keys retain their existing
read/sign path and managed Linux keychain writes. Fresh registrations cannot use
`legacy-auto`; that encoding is reserved for adoption. Linux native signing inputs also remain refused by that helper boundary.
This means AppRole, op service-account and bw cannot complete their Linux native
input lane until a reviewed uniqueness-capable interface is implemented. KV
borrowed token-file input remains available to its opt-in adapter lane. Darwin's
fixed existing-item read retains its separately gated platform behavior.

Desktop 1Password is an explicit `source-unsupported-profile` refusal for both
interactive operations and routine audit, before native inputs, IPC or helper
spawn. No desktop IPC implementation is shipped. It is audit-ineligible even
when unlocked; setting interaction or qualification fields cannot enable it.

The source factory accepts canonical base64 of a 48-byte Ed25519 PKCS#8 DER key,
with at most one terminal LF or CRLF. It refuses other encodings and a different
SPKI before returning a signer. All source failures are sanitized EffectLedgerError
reasons; backend bodies, stderr, tokens and locators are not diagnostic text.

An audit intent/reconcile pair shares a single-flight load within an eight-second
operation. Source/auth work has two seconds, key use ends by six seconds and
cleanup has its own two-second best-effort budget even after expiry. The next pair reloads. Explicit source
handles expire within sixty seconds and callers dispose sooner. Owned buffers
are wiped, but JavaScript strings, OpenSSL allocations, swap and core dumps are
not claimed to be zeroized. A failed reconcile preserves the saved intent and
blocks the tool. Cleanup failure must not describe a saved intent as unsaved.

KV reads exactly the registered positive version, path and field over a dedicated
CA-pinned HTTPS connection. AppRole login and GET share the operation deadline. Owned revoke-self always
gets an independent two-second best-effort budget on disposal.
Borrowed token files are never revoked. No retries, health requests, latest-version
fallback, Jev cache or ambient Vault token are used. Jev guards run before cache,
CA and native reads and after awaits, including direct resolver consumers.

OpenBao policy is the real boundary: deny Jev identities access to signing
AppRoles and KV paths, including all server aliases. The Jev guard compares
normalized literal origins; an IP or DNS alias for the same server is not detected.
The transport exposes neither cached resolved addresses nor a peer CA/SPKI pin
to this pre-credential guard. No cheap identity comparison is available, so no
additional DNS lookup or TLS probe runs here. Configure consistent origins, but
never rely on that convention as access control.

The manager children receive environments constructed from empty. Only the
dedicated `op` child receives OP_SERVICE_ACCOUNT_TOKEN; OP_CACHE and OP_DEBUG are
false. Only each `bw` child receives BW_SESSION and the registered private state
directory. Bitwarden checks server/user/unlocked state, syncs successfully and
then reads the fixed password item. Item and user IDs must be canonical lowercase
UUIDs, so `bw get` cannot interpret a name as a search. State locking uses the
existing generation-fenced owner lease and reclaims only proven dead owners. A collection on a broad personal account is
insufficient: a dedicated signing account is required. Its stored unlocked session
has protection comparable to a private file and does not resist same-UID compromise.

Read-only sources cannot provision or rotate. Retain the predecessor, prepare a
distinct immutable KV version/item/blob/unique entry externally and review its
public SPKI. Inspect the existing binding using `aiwg effect keys inspect
--workspace ABS --format json`. Do not switch the active pin until the host plan
and existing dual-signer rotation both support the transition. Loss of the
predecessor does not permit replacement genesis. Resealing the same TPM key, once
supported, is an authorized metadata change; lost root quorum requires a fresh
installation and fresh role approvals. Source changes do not activate strict
approval policy or rewrite historical public verification keys.

## Registration and enrollment

These are technical record and preview interfaces, not instructions to enable
an unqualified source. Public registration also accepts a separate file approval
provider and transit routine provider; see the
[key storage walkthrough](key-storage-options.md#choose-and-check-before-changing-anything).

Use the existing host registry transaction and `aiwg effect keys` surface. In an
already adopted workspace, prepare protected public records matching the existing
HostKeyRegistry definitions. Register dependency tools, credential inputs, then a
provider with `qualification:null`, each using a newly observed registry digest:

```sh
aiwg effect keys register --workspace ABS --record-kind tool --record-file ABS --expected-registry-digest sha256:HEX --dry-run
aiwg effect keys register --workspace ABS --record-kind credential-input --record-file ABS --expected-registry-digest sha256:HEX --dry-run
aiwg effect keys register --workspace ABS --record-kind provider --record-file ABS --expected-registry-digest sha256:HEX --dry-run
```

Review the frozen proposal and use its ordinary administrative grant/authorize
flow; terminal-policy workspaces may rerun the exact candidate with --interactive
for digest confirmation. Records contain public descriptors, never secret values.
Registration is insert-only. Qualification uses the same command with
`--record-kind qualification`; its closed kind-specific record is content-hashed
and installed in the existing host qualification store through that transaction.
Provider/closure/manifest/version/budget/outcome mismatches refuse. Exported
source product switches remain false even with passing-looking fields. Transit
is an advanced, optional routine-signing path after the default file-key setup.
Ask: “Give me the OpenBao qualification command and explain its probes before
I run it at my terminal.” After registering inputs and the unqualified provider:

```bash
node "$AIWG_ROOT/tools/security/qualify-transit.mjs" --workspace "$WORKSPACE" \
  --provider-ref "$PROVIDER" --subsystem job --evidence-dir "$EVIDENCE" \
  --operator "Local operator" --interactive
```

Use an existing protected mode-0700 evidence directory. The person types
`qualify-transit`, reviews real measurements and the ten-minute deadline, and
types `accept-qualification`. The tool imports its measured record through the
existing qualification writer. File keys require none of these transit steps.
Qualification accepts current resources or the exact next dormant routine
enrollment in that workspace. Enrollment checks the resulting registry digest of
resources and loads only public server metadata, never the transit private key.
File approval registration reuses strict enrollment's routine identity/history
separation, adds path separation, and verifies the protected file's SPKI after
consent. It does not activate strict policy or grant authority. Missing files,
unsafe permissions, repeated IDs, shared routine paths and shared key fingerprints
refuse. See the [full file and transit commands](key-storage-options.md#use-a-file-key).

`aiwg effect keys enroll --workspace ABS --subsystem S --routine-ref ID
--expected-registry-digest sha256:HEX --dry-run` uses the same source factory and
refuses an unqualified source before private IO. Enrollment and rebind preserve
key pins, genesis, approval policy and history. Source-backed selectors do not
activate strict approvals. Worker hook preparation and subsequent settings reads
recheck the selected factory, registry generation and the all-source authority
denial manifest. The TS and .mjs workers consume the existing shared host loader.

Cleanup errors report structured `recorded` and `cleanup` fields. In particular,
a committed index claim or record remains recorded when source disposal/revocation
fails. An audit reconcile error keeps its original failure and reports cleanup
separately; signing is never retried automatically.

## Operator live lanes on titan

All live tests are opt-in and **not-run here**. Use a disposable Linux account
named `aiwg-source-*`, a fresh home, a dedicated vendor test vault/account and
synthetic signing material. Do not use your normal HOME or production state.
These tests never attach qualification, change external items, reset/reseal a
TPM, or enable a release switch. They require operator-provisioned prerequisites.

Prepare an account-owned mode-0600 public fixture registry beneath that account's
home, under 0700 parents. Use the existing HostKeyRegistry schema, empty
projects/tombstones, exactly one provider and its complete pinned tool closure,
credentialInputs and required Jev refusal tuples. No credential values belong in
this fixture. Create a fresh 0700 report directory under the disposable home.

Valid LANE values: `openbao`, `vault`, `op-service-account`, `bitwarden`, `tpm`,
`op-desktop`, `keepassxc`. Test OpenBao and Vault independently, with explicit KV
version/field, registered HTTPS origin and CA, and separately reviewed ACLs. A
borrowed token-file fixture is supported; AppRole/native manager inputs hit the
Linux uniqueness refusal described above. TPM requires a reviewed conforming
PCR7 blob, systemd259 client/broker, exact UID/name and read-only device/broker
access. Broker defaults with mask 0 refuse. Desktop/KeePassXC lanes verify only
the documented refusal; they are not positive interoperability evidence.

Run the source read lane once, then run each MATRIX value `latency`, `rotation`,
`leaks` separately. Replace public placeholders only:

```sh
env -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u NO_PROXY \
  -u http_proxy -u https_proxy -u all_proxy -u no_proxy \
  -u NODE_EXTRA_CA_CERTS -u SSL_CERT_FILE -u SSL_CERT_DIR \
  AIWG_TEST_KEY_SOURCE=LANE AIWG_TEST_KEY_SOURCE_REGISTRY=FIXTURE \
  AIWG_TEST_KEY_SOURCE_REPORT_DIR=REPORT_DIR AIWG_TEST_KEY_SOURCE_MATRIX=MATRIX \
  nice -n 19 npx --no-install vitest run --config config/vitest.key-sources-live.config.js \
  test/unit/effects/key-sources-live.test.ts
```

For rotation, also set `AIWG_TEST_KEY_SOURCE_SUCCESSOR_REGISTRY` to a separate
protected fixture containing a distinct immutable successor and public pin, and
`AIWG_TEST_KEY_SOURCE_FAULT_REGISTRY` to a disposable unavailable/locked/lost
predecessor fixture. No external item is changed by the tests. The lane proves
read-only mutation refusal, successor loading, old-pin mismatch refusal, loss
refusal and historical public signature verification; automatic source rotation
remains refused.

Latency records ten complete adapter/ledger audit pairs plus concurrent source
contention, cold/warm maxima and disposal within the eight-second envelope. It
uses the explicit embedding seam in isolated temp ledgers, so it does not prove
production host acceptance or worker isolation. Leak tests scan those ledgers and
manager state for plaintext canaries, check argv/notices and unrelated child env,
and exercise pre-cancellation. Reports contain public counts/timings/outcomes and
`qualificationEligible:false`; no tokens, key bytes, raw errors or locators.
Existing report filenames refuse overwrite: use a fresh report directory per run.

Operator evidence must separately cover actual product/broker versions, server
policy/TTL/use-count, wrong UID/name/PCR, user-service operation, fault/cancel
latency, real /proc/FD and abstract-IPC worker isolation, same-key reseal/loss
procedure and independent review. Unsafe TPM/reset/dbx drills require separately
authorized disposable material. No worker executed these live tests or destructive
operations, and no passing mock is qualification. Never extend the hook budget,
skip bw sync, weaken the seal, or retain a key across audit pairs.

For TPM, the additional UID/name test is selected automatically and remains
not-run without `/dev/tpmrm0`. A matching decrypt must succeed before the two
negative decrypts count. Repeat in the disposable account's user service, using
absolute reviewed paths and a fresh report directory. The following is a public
operator template; replace all uppercase operands with that fixture account's
values. It never carries credential values:

```sh
systemd-run --user --wait --collect --pipe \
  --property=WorkingDirectory=TRUSTED_WORKTREE \
  --property=LimitCORE=0 --property=UMask=0077 \
  /usr/bin/env -i HOME=DISPOSABLE_HOME PATH=/usr/bin:/bin LANG=C LC_ALL=C \
  AIWG_TEST_KEY_SOURCE=tpm AIWG_TEST_KEY_SOURCE_REGISTRY=FIXTURE \
  AIWG_TEST_KEY_SOURCE_REPORT_DIR=FRESH_REPORT_DIR \
  /usr/bin/nice -n 19 PINNED_NODE TRUSTED_WORKTREE/node_modules/vitest/vitest.mjs \
  run --config TRUSTED_WORKTREE/config/vitest.key-sources-live.config.js \
  TRUSTED_WORKTREE/test/unit/effects/key-sources-live.test.ts
```

Grant only the reviewed read-only fixture blob and required broker/device access;
missing access refuses. Record the service's actual client/broker/kernel closure
and sanitized failure reason separately. This command does not install units,
change polkit, provision keys, or confer qualification. Desktop and KeePassXC
refusal-only lanes need the selected LANE and fresh REPORT_DIR, with no credential
fixture, vendor session or device access.

The latency and leak matrices also require
`AIWG_TEST_KEY_SOURCE_FAULT_REGISTRY`. Latency records source-load, state-lock
wait, cleanup, fault and in-flight cancellation durations as well as complete
pairs. If a source completes before cancellation, that is recorded honestly and
fails the cancellation criterion; the lane never replays a signing operation.
The leak lane exercises both success and refusal plus a checkpoint Git child in
a new temporary repository (no commits). Its canary assertions report booleans
only, so a failed leak check does not print the key or token it detected.
