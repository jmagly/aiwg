# Tiered authorization threat model

| Document control | Value |
| --- | --- |
| System / ID | AIWG tiered authorization / COT-4936 |
| Created / reviewed | 2026-12-10 / 2026-12-11 |
| Status | Draft; independent security and operator review pending |
| Classification | Public |
| Method | `chain-of-trust-design` skill and template; bound crypto rules |
| Scope | Existing trust root, effect ledger, HITL resolver, roles, administrative consumers and emergency lifecycle |

This model accompanies the [operator guide](../guides/tiered-authorization.md).
It describes the merged implementation, not a new authorization store. The
provider signed-role, OS, admin and proof UAT passed on 2026-12-12 with Codex 0.172.0, Claude Code 2.1.346 and Muse 1.4.28. It ran from a source build with synthetic keys and a simulated operator. Test names below
are repository evidence, not proof that a deployed provider enforces a boundary.

## Trust anchors

| Anchor / holder | Protection and compromise impact | Rotation / recovery | Tested evidence |
| --- | --- | --- | --- |
| Initial root and its independent digest / operator and root custodians | Trusted distribution and protected host acceptance are assumptions. Host acceptance pins root digest/version; a hostile account can replace the registry too. Self-signature does not establish initial identity. | No lost-quorum recovery. Use a new root in a fresh supported installation and approve roles again. | Initial ceremony and hostile root/state replacement together: **uncovered**. Later candidate rejection: C1 below. |
| Offline root signing keys / root custodians | Offline custody and independent groups are operational requirements; root quorum compromise can authorize attacker principals and scope. AIWG does not attest hardware custody. | Next consecutive root signed by old and new thresholds; retain suspect evidence. | Transition behavior C1; physical custody and quorum-loss recovery: **uncovered**. |
| Standard/admin host effect keys / designated delegated principals | Existing host key provider; possession permits signing within delegated scope. A compromised host may forge capture provenance. | Revoke affected key/time/scope through next signed root; rotate the existing effect keyring. | C2–C4; real custody recovery drill: **uncovered**. |
| Separate emergency key / emergency custodians | Must not alias a standard/admin key. Compromise permits bounded emergency actions and false notifications/review evidence within authority. | Effective key revocation ends active emergency authority; preserve history and review. | C5, C18; hardware separation/custody: **uncovered**. |
| Native MCP client, authenticated host and approval display / operator | Only explicit native form acceptance creates positive grants. Session/client identity is provenance, not independently proven personal identity. Malicious host/client can lie about the display. | Stop capture, replace compromised client/host, rebootstrap pins independently and reapprove grants. | C9–C10; human identity and display authenticity: **uncovered**. |
| Clock, runtime, filesystem and local pinned state / host administrator | Trusted time and root version/digest detect rollback relative to retained state. Root compromise can replace verifier and state together. | Restore from independently trusted runtime/state; correct clock without decreasing trusted time. | C11; OS/firmware integrity and backup restoration: **uncovered**. |

### What authenticates the authenticator?

The operator chooses the initial pin; consecutive dual-threshold transitions
authenticate later roots. An independently checked first pin supplies a separate
anchor. A one-person pin on the same computer has no independent check. The
root's self-signature only proves internal consistency. The local root digest/version and monotonic
trusted time authenticate subsequent reads **only while their state is trusted**.
Storing a root and its digest on the same attacker-writable disk does not solve
bootstrap trust. A root supplied inside a proof bundle is not an independent pin.

The verifier itself runs inside the operator-selected Node/runtime/OS installation.
AIWG authorization does not provide measured boot or attest that runtime. The
recursion therefore terminates in a documented assumption: the operator trusts
the initial distribution channel, host, native client and protected pin/state.
The host administrator owns that assumption; root custodians own independent
pin distribution. This draft does not certify that a particular deployment has
accepted or tested it. If it cannot be accepted, block bootstrap and establish
an independent hardware/physical anchor first.

## Bootstrap and execution chain

```mermaid
flowchart TD
  O[Operator independent bootstrap pin] -->|assumed trusted delivery and runtime| R[Pinned signed root and state]
  R -->|consecutive old and new thresholds| N[Next root with delegations and revocations]
  N -->|Ed25519 key fingerprint and scope containment| K[Host principal and effect key]
  H[Human native form confirmation] -->|trusted client and host capture| G[Signed v2 grant]
  K -->|DSSE signature and grant payload digest| G
  G -->|verified ledger history and current HITL checks| A[Scoped action decision]
  A -->|signed receipt and locked use accounting| E[Administrative consumer executes]
  G -->|signed checkpoint and complete writer prefixes| B[Offline proof bundle]
  R -->|independent root equality and signatures| B
  B -->|standard tier, pinned digest, role record match| W[Worker launch gate]
```

The human-confirmation arrow is an independent trust boundary, not a signature
derived from issue text. Role bundles bind the YAML and assignment to their
signed grant; operational effects still pass their own policy/role checks.
Requests without worker proof flags retain existing launch policy; the generic
proof gate does not mandate proofs for every worker.

## Verification matrix and failure behavior

| Stage | Authenticator / source | Failure behavior and limit |
| --- | --- | --- |
| Initial verifier and pin | Independent operator distribution; host integrity assumption | Stop if provenance is unknown; no self-pinning from a bundle. Not automatically enforced against root host compromise. |
| Root transition | Existing pinned state, consecutive version, old/new signature thresholds | Refuse unsigned, changed-reference or rollback candidates. Registry-last journaling retains exact snapshots; pending or mismatched pairs refuse. |
| Grant | Existing ledger signature, payload binding, keyring, pinned principal, delegation and revocation | Reject invalid authority; ledger integrity failures suppress durable grants. Derived indexes are not authority. |
| Administrative action | Current governing layers, tier ceilings, independent approval threshold, exact input digest/scope | Refuse missing or stale authority before writes; consumed authority is not refunded after execution failure. |
| Role | Exact YAML digest, assignment, workspace and signed grant record | Refuse edits/reassignment, expired/revoked or missing history. Qualification is required for enforcing tools/paths/gates/audit. |
| Offline bundle | Independent root, signatures, keyring rotations, checkpoint inclusion, windows | Refuse incomplete, mismatched, expired, revoked or stale evidence. Cannot discover later revocations. |
| Worker | Host rechecks proof and role before launch, matches role record, pins bundle digest | Refuse changed evidence or nonstandard tiers; worker-authored success claims remain unverified. |
| Emergency issue/use/review | Separate delegated key, native acceptance, every-layer ceilings/notifications, signed receipt/review | Issue delivery failure closes; use delivery failure records/warns and may continue. Evidence persistence failure closes. Review never restores authority. |

### Pattern selection and crypto rules

Pattern A (signed blob/offline authority) is adapted to signed root transitions
and ledger envelopes. Pattern D (operator-carried independent fingerprint) is
the recommended physical bootstrap cross-check, **uncovered** as a ceremony.
Patterns B/C (signed live image/measured boot) are not implemented by this
authorization subsystem. Their absence is an explicit host-integrity assumption,
not a claim that signature checks protect against a malicious OS.

The implementation uses the existing Ed25519/DSSE and canonical digest contracts.
This documentation introduces no cipher, encryption CLI or KDF. The bound
`crypto-flag-verification`, `no-adhoc-kdf` and `no-unauthenticated-encryption`
rules therefore introduce no new cryptographic operations. For
`no-key-reuse-across-purposes`, emergency-key separation is tested (C5); standard
grants and receipts deliberately reuse the existing effect signer. Independent
physical root/host custody and broader purpose separation remain **uncovered**;
do not represent ledger reuse as universal key separation.

## Threat and mitigation coverage

Each row identifies its actual mitigation and exact test title. Parameterized
titles retain their source placeholders. “Uncovered” means no matching test was
found; it is not a claim that an operational recommendation is enforced.

| ID / threat | Mitigation and remaining exposure | Real test path and test name |
| --- | --- | --- |
| C1 Root substitution/rollback | Offline-signed consecutive transitions under old/new thresholds; root/state pin. Initial independent authentication remains an assumption. | [test/unit/config/authorization-principals.test.ts](../../test/unit/config/authorization-principals.test.ts): `refuses unsigned, wrong-reference, unchanged and rolled-back candidates without changing state`. Initial ceremony: **uncovered**. |
| C2 Standard key compromise | Scoped revocation, compromise interval and existing dual-signed rotation; earlier signatures outside interval may remain valid. | [test/unit/effects/authorization-trust.test.ts](../../test/unit/effects/authorization-trust.test.ts): `retains earlier %s grants while rejecting the compromise interval across key rotation`. |
| C3 Admin key compromise | Exact action digest, bounded lifetime/uses, independent threshold; a stolen eligible key can still sign within its authority. | [test/unit/policy/hitl-administrative.test.ts](../../test/unit/policy/hitl-administrative.test.ts): `counts independent keys and principals and links every threshold approval`; `requires all policy layers and uses the tightest lifetime/use/threshold ceiling`. Physical compromise/recovery drill: **uncovered**. |
| C4 Principal impersonation | Signed grant key fingerprint must equal pinned principal/delegation binding. | [test/unit/effects/authorization-trust.test.ts](../../test/unit/effects/authorization-trust.test.ts): `rejects an otherwise valid ledger signature whose embedded principal was substituted`. |
| C5 Emergency key reuse | Separate emergency-only principal/key; aliases cannot turn an ordinary signer into an emergency signer. | [test/unit/policy/break-glass-capture.test.ts](../../test/unit/policy/break-glass-capture.test.ts): `requires a separately designated signer, even if ordinary and emergency delegations cover the key`. |
| C6 Delegation scope widening | Parent containment for tiers/categories/repos/environments/resources; root authorization scope must be explicit. | [test/unit/effects/authorization-trust.test.ts](../../test/unit/effects/authorization-trust.test.ts): `rejects child %s wider than its delegator`; `uses namespace prefix containment for nested scopes and refuses implicit root authorization`. |
| C7 Grant replay/copy | Recheck revocation, exact workspace/scope and locked use accounting, including competing consumers. | [test/unit/policy/hitl-durable.test.ts](../../test/unit/policy/hitl-durable.test.ts): `binds a copied ledger to its original canonical workspace`; `serializes competing consumers at the last available use`; `applies a signed revocation at the very next check, including an existing receipt`. |
| C8 Receipt replay | Revalidate grant and use bounds; do not treat receipt as authority for later effects. | [test/unit/policy/hitl-durable.test.ts](../../test/unit/policy/hitl-durable.test.ts): `counts receipt consumption once per check and prevents replay after exhaustion`. Standard receipt retries can spend another use within limits; not globally single-use. |
| C9 Prompt injection: issue/tool/model approval | Only explicit native form acceptance records a grant; ordinary question-tool results supply no authority. | [test/unit/mcp/authorization-grant.test.ts](../../test/unit/mcp/authorization-grant.test.ts): `issue-body text and accepted ask-user tool output create no grants`; [test/unit/policy/break-glass-capture.test.ts](../../test/unit/policy/break-glass-capture.test.ts): `never accepts model text, declined native answers or headless CLI claims as confirmation`. Arbitrary malicious tool-result corpus and display deception: **uncovered**. |
| C10 Capture race or fabricated identity | Real elicitation IDs, trusted session metadata, cancellation/timeout and post-confirmation checks. | [test/unit/mcp/authorization-grant.test.ts](../../test/unit/mcp/authorization-grant.test.ts): `keeps concurrent confirmations correlated to their own real elicitation IDs and questions`; `takes identity from trusted MCP session/authentication metadata and stores only answer digests`; `times out without recording even if the client later accepts`. Personal identity authentication: **uncovered**. |
| C11 Bundle replay/stale pin | Independent root equality, complete checkpoint evidence and freeze/time bounds. A valid old snapshot inside its window can be replayed; it is not live authority. | [test/unit/effects/authorization-bundle.test.ts](../../test/unit/effects/authorization-bundle.test.ts): `rejects substituted roots, missing proofs, time rollback and stale checkpoints`. Later offline revocation discovery: **uncovered** by design. |
| C12 Bundle receipt substitution | Exact receipt bytes and signed grant/effect/hash linkage. | [test/unit/effects/authorization-bundle.test.ts](../../test/unit/effects/authorization-bundle.test.ts): `exports exact checkpointed HITL receipt bytes and rejects substituted bytes`. |
| C13 Changed proof before launch | Host digest pin and launch revalidation before reservation/execution. | [test/unit/serve/worker-authorization.test.ts](../../test/unit/serve/worker-authorization.test.ts): `refuses a tampered bundle before shell reservation and records a verified digest in shell results`. |
| C14 Action-digest replay | Canonical intent and per-digest use accounting; a fresh grant does not reset a spent admin digest. | [test/unit/policy/admin-plan.test.ts](../../test/unit/policy/admin-plan.test.ts): `canonicalizes equivalent normalized input and enforces single use`; [test/unit/cli/administrative-deployment.test.ts](../../test/unit/cli/administrative-deployment.test.ts): `names a different-intent grant mismatch and leaves every file untouched`. Reissuing a grant after exhausting the same digest: **uncovered** as a dedicated regression. |
| C15 Overlong emergency window/scope | Tightest every-layer lifetime/use ceiling, greatest threshold; platform constraints still win. | [test/unit/policy/break-glass-resolver.test.ts](../../test/unit/policy/break-glass-resolver.test.ts): `needs every governing layer and the tightest ceiling, while platform prompts remain authoritative`; `requires independent keys, principals and independence groups for m-of-n`. |
| C16 Notification suppression at issue | Mandatory channels, signed HMAC webhook attempts or activity-log delivery; no active grant on failed issue delivery. | [test/unit/policy/break-glass-capture.test.ts](../../test/unit/policy/break-glass-capture.test.ts): `notifies with a signature using the A2A header convention and records the grant only after delivery`; `fails closed on failed issue notification; only failed delivery evidence remains`. Receiver delivery beyond the configured endpoint: **uncovered**. |
| C17 Notification loss at use | Signed failed delivery evidence and warning; consumed action may proceed. No automatic retry; crash between consumption/delivery remains a gap. | [test/unit/policy/break-glass-lifecycle.test.ts](../../test/unit/policy/break-glass-lifecycle.test.ts): `records and warns on use notification failure while retaining the receipt and consumption`. Crash-delivery recovery: **uncovered**. |
| C18 Unreviewed emergency / compromised key | Expiry/revocation opens durable review; current principal signs outcome; key revocation ends active emergency authority. | [test/unit/policy/break-glass-lifecycle.test.ts](../../test/unit/policy/break-glass-lifecycle.test.ts): `escalates exactly at expiry and opens a durable review until a signed principal outcome clears it`; `revocation opens review immediately and cannot be undone by a review`; `trust-root key revocation removes authority but preserves the mandatory review history`. Human actually completing review on time: **uncovered**. |
| C19 Role tampering/reassignment | Exact YAML, signer, delegation, assignment, workspace and record binding; reapprove edits. | [test/unit/roles/bundle.test.ts](../../test/unit/roles/bundle.test.ts): `fails verification on %s tampering`; `requires a fresh standard grant for role edits and assignments`. |
| C20 Role scope widening | Refuse role wider than delegation; role management grant has no operational effect authority. | [test/unit/roles/capture.test.ts](../../test/unit/roles/capture.test.ts): `never asks or records when a role is wider than the existing delegation`; [test/unit/roles/operational-scope.test.ts](../../test/unit/roles/operational-scope.test.ts): `a signed role approval never grants operational effect authority`. |
| C21 Tool/path escape | Deny wins; conjunctive role/brief paths, canonical symlink targets, gates retain precedence. | [test/unit/roles/compile.test.ts](../../test/unit/roles/compile.test.ts): `research refuses Write/Edit and outside-brief paths, with the role name`; `resolves symlinks and new-leaf ancestors before path authorization`; `role HITL ceilings and gates take precedence over session authorization`. Offline vendor-hook payloads and named file grant rendering: [test/unit/models/worker-role-hooks.test.ts](../../test/unit/models/worker-role-hooks.test.ts), including signed-role/brief/settings rechecks, all three vendor payload projections, per-level activity audit and launch correlation. Unknown tools and code wrappers refuse. Claude/Muse refuse shell. Codex Bash requires a verified running OS boundary, keeps medium command impact, and respects compiled ceilings; individual read-gated Codex roles refuse at launch. Parsed patch headers check all write paths and move targets. Shipped research low-impact approval gates remain enforced. Live provider enforcement: pending C27. |
| C22 Purged authority history | Do not replenish uses or restore revoked roles when signed history is purged. | [test/unit/policy/hitl-durable.test.ts](../../test/unit/policy/hitl-durable.test.ts): `does not replenish maxUses after a use record is tombstoned`; [test/unit/roles/history.test.ts](../../test/unit/roles/history.test.ts): `never restores a role when a revocation record is purged`. |
| C23 Stale config/deployment plan | Bind normalized source/config/destinations and prior bytes; refuse stale preimages. | [test/unit/cli/administrative-deployment.test.ts](../../test/unit/cli/administrative-deployment.test.ts): `dry-run and apply recompute the same canonical digest, including sorted flags`; [test/unit/policy/admin-plan.test.ts](../../test/unit/policy/admin-plan.test.ts): `detects changes to absent and present file preimages and refuses external resources`. |
| C24 Reviewed stage drift | Retained reviewed provider session refuses instead of preparing a replacement. | [test/unit/providers/provider-prepare-coordinator.test.mjs](../../test/unit/providers/provider-prepare-coordinator.test.mjs): `never re-prepares a reviewed stage when its preimages become stale`; [test/unit/providers/rule-deployment-plan.test.mjs](../../test/unit/providers/rule-deployment-plan.test.mjs): `rejects %s drift before any promotion`. |
| C25 Erasing admin ceiling | Authorize whole authorization replacements against current policy; disabled ceiling still enforces. | [test/unit/config/administrative-consumers.test.ts](../../test/unit/config/administrative-consumers.test.ts): `does not let whole authorization replacements erase the ceiling without a grant`; `keeps enforcing a disabled administrative policy and retains threshold refusals`. |
| C26 Hook/delegation write bypass | Use existing admin adapter for standalone hooks and standard-delegation changes in any root candidate. | [test/unit/cli/administrative-hook-installers.test.ts](../../test/unit/cli/administrative-hook-installers.test.ts): `synchronous Muse installation keeps its API and refuses before any writes`; [test/unit/config/administrative-consumers.test.ts](../../test/unit/config/administrative-consumers.test.ts): `gates standard-delegation edits carried by a revoke-key candidate`. |
| C27 Cross-provider boundary | Require qualified enforcing installations before signed-role launches; exercise role happy path, out-of-role refusal, admin apply and proof verification on codex, muse and claude. | Claude mechanics covered by [worker-role-hooks.test.ts](../../test/unit/models/worker-role-hooks.test.ts): namespace-probe refusal (including degraded opt-in), named read-only/writable bwrap grants, network denial, content-addressed settings and changed hook/boundary qualification bindings. All three vendors have ephemeral hook registration and host action mapping. [worker-role-vendors.test.ts](../../test/unit/models/worker-role-vendors.test.ts) covers config/command/provider tampering, default live-required refusal, inactive hooks, ignored denial, an independently unavailable native write, malformed writes and target preservation using synthetic CLIs. The explicit doctor live canary records actual callback evidence in the existing signed installation; help, hooks/list and Muse plugin dispatch alone cannot qualify it. The smoke requires the bound vendor and fresh correlated write-deny plus file-read-allow or Codex command-allow audit events; Bash allowance alone is not a token-read proof. [authorization-providers-live.uat.ts](../../test/uat/authorization-providers-live.uat.ts) runs the whole journey on all three vendors with real models; it is manual because charges apply. **Uncovered**: automatic managed-policy-file drift detection. Codex uses an exact Bash read and sequential apply_patch controls in its canary. A private tmpfs HOME and vendor config directories isolate user hook/config/plugin layers; named auth inputs are read-only. Namespace/marker/root and authority-path checks prevent outside-boundary calls for all three vendors. Claude OS qualification records sandbox only after a passing probe. [worker-role-codex.test.ts](../../test/unit/models/worker-role-codex.test.ts) covers these offline seams. Ordinary shell effects rely on OS confinement, not per-file or semantic-effect hook inspection; low-impact read gates are unsupported and refuse launch. The host owns receipt consumption and signed decision audits; no writable record grants enter the unit, including for Bash. Live results are conductor-run and dated above; CI does not repeat them. |
| C28 Future update bytes | Digest binds normalized update request; existing distribution verification must authenticate future bytes separately. | [test/unit/cli/administrative-deployment.test.ts](../../test/unit/cli/administrative-deployment.test.ts): `normalizes update channel/version/offline selectors and refuses ignored target syntax`. End-to-end future-package authentication in this slice: **uncovered**. |
| C29 Unrelated proof attached to a role | Require the same selected grant and signed record as the role assignment, including saved plans and launcher overrides. | [test/unit/serve/worker-access-role.test.ts](../../test/unit/serve/worker-access-role.test.ts): `requires the proof to cover the exact role assignment at resolution and saved-plan revalidation`. |
| C31 Host network namespace / egress proxy | All roles unshare net; enabled roles use a per-launch CONNECT socket via a loopback relay. Resolve once, reject every nonpublic/host-interface answer set, connect to a checked numeric IP; never inherit upstream proxies. Strict deny includes vendor inference. | [worker-role-network.test.ts](../../test/integration/worker-role-network.test.ts): host abstract sockets, loopback and LAN isolation, proxy private/mixed/rebinding refusal, injected public egress, argv/stdio/status and signal cleanup. [worker-role-proxy.test.ts](../../test/unit/models/worker-role-proxy.test.ts): mapped/NAT64/CGNAT/host-interface policy, bounded headers, DNS jobs, deadlines, capacity and content-free refusal audits. Argument files are deleted before vendor start; abandoned preparation leases expire. Host SIGKILL may leave socket names, reaped on next launch. Bash can read the read-only vendor sign-in file and network-enabled roles could exfiltrate it; public egress is not credential isolation or a vendor-only allowlist. |
| C30 Read-only-host authority escape | Empty-root bwrap profile restores named inputs only; private run/home/tmp trees, masked sockets, dropped connection/key variables, private network namespaces for every role and capabilities dropped. No ledger signing key or host credential-service handle enters the worker. Host owns a per-launch bounded decision socket and rechecks role/revocations, bundle/brief digests, ceilings, realpaths, HITL and signed audit for each call; the inside hook verifies the running boundary before forwarding raw input. Systemd owns lifecycle only. | [worker-role-boundary.test.ts](../../test/integration/worker-role-boundary.test.ts): real allowed write/forbidden read/outside-write controls; user systemd-run/systemctl escape attempts checked from outside; ledger/SSH/Docker and workspace socket hiding; always-private network namespace; actual hook allow/deny; all-vendor running proof; tmp/home workspace restoration; deadline kills descendants; vendor --version startup. [worker-role-codex.test.ts](../../test/unit/models/worker-role-codex.test.ts): reachable authority fails running proof. Real file-tool read/write and next-call signed revocation run through registered vendor hook commands. Host receipts and audit artifacts verify against the public key and digests; audit/receipt writes and symlink-swap targets fail inside. Malformed, oversized, slow and excess requests deny; the socket disappears on exit. Directory combining proves all future descendants allowed and excludes any potential forbidden match; irregular entries retain leaf grants. Remaining oversized profiles refuse at the distro bwrap parser ceiling. Any boundary process can request in-role decisions, consume receipt uses or exhaust bounded channel capacity; disconnects/timeouts may consume a receipt without executing an action. Host signer compromise remains outside this isolation guarantee. |

## Trust-root lifecycle threats

The [trust-root operations guide](artifact-trust-operations.md) covers authoring,
acceptance, rotation, repin and upgrade adoption. This table traces the authoring
design's D11 threats into the existing authorization model. Controls describe
the intended boundary and current source owners; they do not claim a custody
drill, real-token test or independent security approval.

| Threat | Control and owner | Residual or operational limit |
| --- | --- | --- |
| Draft, YAML or unsigned-note substitution | `trust-authoring` checks canonical body bytes, retained hashes and role YAML; bytes inspection reports candidate facts from those bytes alone. | Nothing authenticates unsigned edits before the first retained digest or signature. An agent label is not a signed role approval. |
| Wrong role through a wildcard; role key used for ordinary/admin authority | `exact-role-authority` independently compares the delegation's literal digest with the grant's sole role resource at capture, signing and reading. | Different roles may share permissions. Each still needs its own approval. Older evidence without role binding cannot grant role authority. |
| Admin scope copied from the role repo; unusable future maintenance | `trust-paired-installer` and host-registry `administrative` use the frozen effects project and check actual maintenance paths. | A valid signature cannot make disabled or unusable policy eligible. A lost final path can stop maintenance. |
| Root authorizes its own enrollment; project removes its ceiling | Host-registry acceptance uses existing host policy, first-enrollment consent and a persistent administrative latch. | A foreground terminal or automated PTY does not prove a human was present or understood the display. |
| Authority changes hidden in a revocation | `trust-root-diff` permits the special path only for a pure appended revocation with the rest of the signed body unchanged. | A pure revocation may intentionally end the last compromised administrative path. Availability can be lost. |
| Project redirects a signer or cached locator | Host registry owns providers, tuples and public pins; identity/preimage checks repeat after awaits. | Trusted host runtime and account storage remain assumptions. Project config cannot select a new private source. |
| Approval signer forced onto routine custom key | Tuple-first selection binds principal, tier, provider and allowed delegation IDs. | A prospective public lookup grants no authority. Tuple changes need separate authorized enrollment. |
| Silent strict activation invalidates existing grants | Unchanged legacy adoption preserves eligible earlier evidence; strict activation is explicit and requires compatible writers. | Strict enrollment is not available in this slice. Changed delegations on next-root adopt remain unapproved. |
| Attacker supplies matching root/state or redirects payload paths | Fixed project control pair, accepted host root digest/version, retained snapshots and filesystem identity checks. | Host acceptance does not independently attest channel/time history. Same-root state rollback by arbitrary same-UID code remains outside the guarantee. |
| Partial publication, wrong lock order or receipt replay | Existing transaction owner journals snapshots, publishes registry last and resumes the exact attempt. Receipts precede mutation locks. | Preserve pending evidence. A new plan needs new authorization; a crash does not justify editing state. |
| Generic verification creates trust | `artifact-verify` separates read-only verification from explicit state/install writers. | A public verification result conveys no local signing authority. Saving or advancing trust requires a separate explicit operation. |
| File alias, writable ancestor or oversized input | Bounded no-follow reads, ownership/mode checks, public-key validation and exclusive output publication. | Arbitrary unconfined same-UID filesystem or mount races are not defeated by these checks. |
| Duplicate custodian groups or aliases inflate quorum | Custodian validation rejects near-duplicate labels; authority deduplication and readiness checks apply across acceptance routes. | Labels are not proof of independent people. A one-person setup has no independent check, even if files are separately named. |
| Missing minority possession, key alias or malformed P-256 signature | Initial and joining members sign; both transition quorums are checked; SPKI identity and DER signature checks reject aliases and malformed inputs. | Unchanged valid legacy adoption has a deliberate compatibility exception. Root P-256 acceptance does not prove online P-256 approval signing. |
| Global revocation misses a grant or signer backdates evidence | Global key identity and effective/compromise windows are checked on grants. | No external timestamp proves signing time. Already running effects are not cancelled; offline evidence has revocation lag. |
| Repin rolls time/version back, drops revocations or conceals lost quorum | Repin requires forward version/issuance, retained trusted time and identity history; dropped revocations require a digest-bound acknowledgement. Grant-required expired trust refuses terminal repin. | The acknowledgement is a speed bump, not independent review. Lost quorum has no recovery; a new installation needs new approvals. |
| Worker removes its marker or writes authority/startup files | Both environment and filesystem markers plus the host-derived OS boundary protect authority paths and IPC. | Unconfined same-UID code remains outside that boundary. It can compromise the signer or verifier and forge provenance. |
| Credential environment or Jev reaches signing material | Environment preflight, host-only provider selection and worker isolation precede private access. Root authoring uses public metadata only. | These controls assume an uncompromised host. Jev is not root-key custody or recovery. |
| Tests touch operator credentials | The unshipped account launcher and synthetic filesystem/account seams isolate test registries. | Fixture captures are not OS-account qualification. A production HOME override is deliberately unavailable. |
| Output invents independence, hides authority or leaks locators | Public reports show role digest, scope, members and fingerprints, with a short disclosure and worker redaction. | Help lists concrete command grammar and install previews show the root fingerprint, version, custodians and delegations. Operator review of exact bytes and a separately checked fingerprint remains necessary. |
| Device/tool claims exceed measured capability | External root signing is separate from online approval signing; device qualification needs operator evidence. | Software fixtures do not establish hardware custody, PIN/touch behavior or token support. No destructive token-reset recipe is supplied. |
| Documentation outruns implementation | CLI captures and parser checks distinguish supported operations from refused setup and headless steps. | This documentation is not independent review or release qualification. Windows, macOS and containers retain the stated signing refusals. |

Repin preserves host approval bindings **by delegation ID**, including when a
body changes. That accepted residual can let earlier approvals be evaluated
under a changed delegation. Read every before/after body. In contrast, next-root
adopt retains only canonically unchanged principal and delegation bodies.
Reordered entries inside a delegation count as changed, even when their apparent
permissions are equivalent. Such changes remain unapproved until strict
enrollment is available. Neither path revives expired, revoked or otherwise
ineligible grant evidence.

Time, custody and independence remain external trust anchors. Authenticate the
host clock and preserve monotonic trusted time and channel history. Keep root
keys outside ordinary online signer custody. A one-person setup on one computer
is allowed and has **no independent check**. No status line, terminal prompt or
signature establishes civil identity, separate people or physical custody.

## Recovery and rotation

Use the existing [trust operations](artifact-trust-operations.md) and
[grant contract](../contracts/authorization-grant.v1.md). Never repair trust by
editing a digest/state file to fit attacker-supplied bytes.

| Event | Procedure | Tested? / next validation |
| --- | --- | --- |
| Standard/admin key stolen | Preserve evidence; scoped effective/compromise revocation; signed next root and keyring rotation; recheck affected grants. | Synthetic C2; physical drill not run. Operator tabletop required before deployment acceptance. |
| Emergency key stolen | Revoke key, verify authority stops, complete all open reviews, replace separately held key through root transition. | Synthetic C18; custodian tabletop pending. |
| Grant mistaken or excessive | Signed grant revocation, next action/role check refuses, checkpoint fresh history; review emergency if applicable. | C7, C18, C19; operator drill pending. |
| Root quorum lost | No recovery in this implementation: fresh supported installation, new root and role reapproval. | **Uncovered**; root custodian recovery exercise pending. |
| Host or operator media lost | Rebuild trusted runtime, restore authenticated root/state/ledger without rollback, rotate exposed keys. | **Uncovered**; host administrator restore drill pending. |
| Clock rollback | Stop; authenticate time independently, preserve monotonic state and retry. | Verifier C11; operational time repair **uncovered**. |
| Notification outage | Issue refuses; inspect signed use failures and consumed receipt; separately deliver incident evidence. No automatic retry assumed. | C16–C17; endpoint outage tabletop pending. |
| Firmware/TPM failure | Re-establish trusted host independently; no AIWG TPM seal or measured-boot recovery is implemented here. | **Uncovered / external host responsibility**. |

Tabletop log: none performed for this documentation slice. Before operational
acceptance, root custodians and the host administrator must walk through key
loss with quorum intact, quorum loss, and host plus one key compromise; record
date, witnesses, findings and procedure changes. Synthetic tests are not custody
or disaster-recovery exercises.

## Open assumptions and unresolved risks

Root custodians must authenticate the first pin and keep root quorum independent
of online effect signers. The host administrator must protect runtime, clock,
local state and the native MCP client because this layer cannot validate itself
on a hostile host. Operators must classify actual effects honestly: arbitrary
action JSON and an untrusted tool result cannot establish what a shell command
will do. These assumptions are accepted only through deployment-specific review.

A compromised eligible signer can forge ledger-level human provenance; there
is no independent hardware human signature on each native answer. Offline
freshness cannot eliminate revocation lag. Notifications do not guarantee a human
reads them. Review status is durable evidence, not an enforced response deadline
or restoration of authority. Root/OS compromise, coercion, DMA, cold-boot and
hostile-peripheral attacks are not defeated by this subsystem (**uncovered**).

## References and review trail

The skill/template and bound rules are discoverable with AIWG's `show` surface.
Canonical skill: `$AIWG_ROOT/agentic/code/frameworks/security-engineering/skills/chain-of-trust-design/SKILL.md`.
Owning contracts: [grants](../contracts/authorization-grant.v1.md),
[proof bundles](../contracts/authorization-bundles.v1.md),
[signed roles](../authorization-roles.md),
[administrative/emergency consumers](../cli/administrative-authorization.md).

| Date | Review | Disposition |
| --- | --- | --- |
| 2026-12-10 | Documentation source/test mapping | Draft; no independent approval or production readiness claimed. |
| Pending | Independent security reviewer and operator bootstrap/custody review | Required before approved status. |
