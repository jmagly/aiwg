# Offline authorization proof bundles

Export a v2 human grant from the existing authorization effect ledger:

```sh
aiwg effect checkpoint --subsystem custom --project-dir /workspace
aiwg config authorization export --grant GRANT_ID --target /workspace > bundle.json
aiwg config authorization export --receipt sha256:RECEIPT_DIGEST --target /workspace > receipt-bundle.json
aiwg config authorization verify --bundle bundle.json --trust-root pinned-root.json --at 2026-12-10T12:00:00Z
```

The checkpoint must cover every current record in the authorization ledger.
Export fails if a checkpoint is missing or predates a later record, including
a revocation. Export reuses existing public evidence and needs no new grant or
human confirmation. Grant creation still requires native human confirmation.

`--grant` and `--receipt` are mutually exclusive. Receipt selection requires
an exact `sha256:` digest and a checkpointed HITL receipt referring to a durable
grant. The receipt's exact bytes travel with their signed digest binding.
Session-only or policy-only receipts have no portable human grant chain and
cannot be exported through this surface. Legacy v1 grants lack the v2
principal/delegation binding and cannot verify as portable authority.

Verification reads the bundle and an independently pinned trust root. Supply
`--trust-root FILE` from the host's trusted distribution channel. This file is
the caller's pin; do not obtain it from the untrusted bundle sender. When this
flag is omitted, the CLI uses the configured project root and its existing
digest/version-pinned trust state. The verifier never opens the ledger, queries
a checkpoint sink, resolves external URLs, or uses the network. `--at TIME`
sets the verification clock; it must be an ISO UTC time. Missing flag values
fail without prompting, including when stdin has no TTY.

The governed `schemas/effects/AuthorizationBundle.v1.schema.json` document
contains the root version and complete signed root (including nested
delegations and key revocations), the public keyring and signed rotations,
the signed checkpoint, and complete writer hash-chain prefixes through every
checkpoint head. The grant's DSSE envelope is included in those prefixes and
selected by its record hash. This reuses the checkpoint's existing commitment
format; there is no second ledger or permission engine. Omitting a writer,
record or revocation breaks the proof. Purged history fails closed.

The pinned root must match the bundled root exactly as canonical JSON.
The keyring must contain an Ed25519 public-key identity from that root,
anchoring the connected existing dual-signed rotation chain. A trusted
successor can anchor a ring after its genesis principal has been retired.
Verification enforces the v2 signer's delegated scope, threshold, signing-time
windows and the pinned root's compromise intervals. Checkpoints from the
future or older than the root policy's `maxFreezeSeconds` fail.

Offline verification establishes status as of the supplied checkpoint and
pinned root. Revocations or root transitions after that snapshot require a new
bundle and a new independently pinned root. An offline consumer cannot prove
the absence of future revocations. Retain a trusted clock and distribute fresh
pins through the existing root transition process. `--at` supports historical
evaluation with the evidence supplied; it does not reconstruct older root
versions or missing ledger history.

Results use the artifact verifier status and exit-code vocabulary:

| Condition | Status | Exit | Reason |
| --- | --- | --- | --- |
| Valid proof | `verified` | 0 | `VERIFIED` |
| Tampered record/signature/inclusion | `mismatched` | 26 | `CHECKPOINT_INCLUSION_MISMATCH` |
| Expired grant | `expired` | 23 | `GRANT_TIME_WINDOW` |
| Revoked/superseded grant | `revoked` | 24 | `GRANT_REVOKED` |
| Signer outside delegation | `policy-denied` | 29 | `SIGNER_OUTSIDE_SCOPE` |
| Revoked/compromised signing key | `revoked` | 24 | `KEY_REVOKED` |
| Missing required evidence | `offline-evidence-missing` | 28 | `GRANT_EVIDENCE_MISSING` |
| Invalid document | `malformed` | 27 | `MALFORMED_INPUT` |
| Stale checkpoint | `stale` | 25 | `CHECKPOINT_FRESHNESS` |

`bundleDigest` is SHA-256 over the canonical JSON bundle, prefixed `sha256:`.
It binds all transported evidence, including the root, selection and receipt.

## Worker launch integration and #4932 extension point

Pass `--authorization-bundle /absolute/bundle.json` and
`--authorization-trust-root /absolute/pinned-root.json` to `aiwg models resolve`
along with the existing worker request flags. The one-shot
`aiwg ralph-external --launch-worker` entry point also accepts these flags,
including when adding a proof to an existing plan. Resolution validates the bundle
and pins its digest in the invocation. Invocation preparation and saved-plan
revalidation verify again; the raw shell capture guard verifies immediately
before output reservation or worker execution. An unavailable, invalid, expired
or changed bundle refuses that launch. Launcher-owned invocation and exit
records, and raw shell `final-evidence.json`, retain `authorizationBundleDigest`.
Worker-authored claims remain unverified.

This slice adds the generic proof gate for bundle-backed requests. Existing
requests without bundle flags retain their current launch policy. The role
system in #4932 must decide which roles require a bundle and match the verified
grant's categories, targets, environments, resources and verbs to the requested
role and action. Its extension point is `checkWorkerAuthorization` in
`src/serve/worker-authorization.ts`, before a successful check returns. Role
matching and mandatory bundles for roles are deferred to #4932.

Proof verification alone does not consume a grant use, enforce a role, approve
an action, bypass platform prompts, or enable administrative/break-glass
execution. Workers still use the existing HITL action checks and receipt/use
recording. This launch gate rejects nonstandard tiers, preserving the current
fail-safe until those execution paths are explicitly implemented.
