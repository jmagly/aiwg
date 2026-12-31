# Operator Decision Audit v1

Status: supported orchestration contract
Issue: AIWG #1567
Schema: `operator-decision.aiwg.io/v1`

This model records orchestration decisions made by operators or authorized
services. Agentic Sandbox supplies runtime evidence but does not own Mission,
Flow, approval, escalation, override, retention, or review policy.

## Required record

Each approval, denial, escalation, or override contains:

- schema version, globally unique event ID, and timestamp;
- authenticated actor ID, actor type, authentication method, and optional
  roles;
- decision kind, outcome, non-empty reason, policy reference, and data
  classification;
- a SHA-256 digest of the redacted decision context, never the raw prompt;
- correlation IDs where applicable: Mission, Flow, provider, sandbox task and
  session, issue, pull request, HITL prompt, and distributed trace;
- optional graph-profile correlation: graph/version/run/node/node-run identity,
  plus edge, route name/reason, checkpoint, and replay-parent identifiers;
- runtime evidence posture: host/container/VM kind, isolation, session backend,
  transport mode/trust, and immutable evidence references;
- paths redacted during record construction;
- previous-record hash and current-record hash.

At least one correlation identifier is mandatory. Credential values, raw
authorization headers, cookies, CSRF values, provider tokens, and raw prompt
context are not valid audit payloads.

## Integrity and custody

Records are canonicalized and linked through SHA-256 hashes. Readers verify the
chain before accepting another append. Mutation, reordering, or deletion within
an exported segment is detectable. Operators should periodically checkpoint
the segment head hash into an independently protected evidence system; a local
hash chain alone cannot prove deletion of an entire file.

The default JSONL store creates its directory as `0700` and file as `0600`.
Production deployments may replace it with an append-only/WORM or remote audit
sink while retaining the schema and verification behavior.

## Classification, redaction, retention, and deletion

Classifications are `public`, `internal`, `confidential`, and `restricted`.
Retention is configured per classification rather than hard-coded. Pruning is
an explicit operator action: retained records are re-chained, the deletion
count and new head hash are returned, and that maintenance decision must be
recorded in the external audit checkpoint. Legal holds override pruning.

Redaction is recursive and fail-safe for keys or values resembling tokens,
secrets, passwords, credentials, authorization, cookies, CSRF values, and API
keys. Integrations must classify domain-specific response payloads before
append. HITL response content is retained only when policy explicitly permits
it; the default orchestration record stores a digest and outcome.

Graph dimensions use the `aiwg.graph.*` OpenTelemetry namespace and the
`aiwg.flow.graph` A2A metadata key (`graph.flow.aiwg.io/v1`). Route evidence is
not an audit correlation field: adapters store only a classified context digest
or an immutable evidence reference. Route reasons pass through the same
recursive redaction as actor, correlation, and runtime fields. Ordinary
Flow/Mission decisions omit `graph` entirely and remain v1-compatible.

## Review and export

Native JSONL is the lossless review/export format. Each record also maps to an
OpenTelemetry-compatible log record with event, actor, context digest, Mission,
Flow, provider, sandbox task, prompt, and integrity attributes. Exporters must
preserve the native record hash and must not treat OpenTelemetry delivery as
the integrity anchor.

Review tools verify the chain first, then filter by actor, time, decision kind,
outcome, classification, and correlation ID. Evidence handoff includes the
native segment, its head hash/checkpoint, applicable retention policy, and any
referenced immutable runtime artifacts.

## Composition

- #1565 HITL attempts link `prompt_id`, Mission/Flow, task/context, actor,
  channel, outcome, and context digest.
- #1566 scheduling records queue, admission, renewal, denial, timeout,
  cancellation, and preemption with request/Mission/runtime lineage.
- #1657 Mission controls record requested and effective state revisions,
  conflicts/replays, and runtime evidence.
- Cockpit may project and export these records, but cannot mint approval or
  override authority.
- The [effect ledger](./effect-ledger.v1.md) (#2714) records the effects these
  decisions authorize. An effect record carries
  `links.operatorDecisionEventId` (this record's `event_id`) and optionally
  `links.operatorDecisionRecordHash` (its `record_hash`); both are `sha256:`
  digests, so D13 review event IDs (`reviewOperatorEventId`) link directly,
  while a random UUID `event_id` cannot be linked. `aiwg effect verify
  --with-decisions <audit.jsonl>` verifies this chain with
  `verifyDecisionChain` and checks that every linked event exists with the
  linked record hash; a broken chain or a missing event exits 6. The link is
  read-only in both directions: neither store writes the other.

Implementation evidence is in `src/audit/operator-decision.ts` and
`test/unit/audit/operator-decision.test.ts`. Runtime evidence fields align with
AIWG #1615/#1618 and the handoff expected by `roctinam/agentic-sandbox#234`.

## Detached rehearsal decisions

Use this workflow to record reversible rehearsal answers on an enrolled Linux
host. Each approval covers recording one ordered batch. It grants no permissions,
executes no answers and cannot authorize production or key adoption.

### Bootstrap

1. Check the project's [registered routine key](../security/artifact-trust-operations.md#adopt-after-upgrading)
   with `aiwg effect keys status --workspace "$PWD"`. The selected subsystem
   (default `delivery`) needs an initialized ledger keyring and an enrolled
   signer usable without an interactive terminal. Run on the host outside any
   worker or role boundary.
2. The human keeps a **separate** Ed25519 private key on a trusted review
   machine. Never use a current or former routine key as the human key.
   Export only its public key. Compare the lowercase SHA-256 fingerprint
   of its SPKI DER with the administrator over an independent authenticated
   channel. Both parties compute it locally.

   ```sh
   openssl pkey -in human-private.pem -pubout -out human-public.pem
   openssl pkey -pubin -in human-public.pem -outform DER | openssl dgst -sha256
   ```

3. An administrator installs the verified public key on the recording host.
   Use a trusted directory outside the project, a root shell, Bash, OpenSSL,
   jq and util-linux `/usr/bin/flock`. Set `KEY_ID` to the independently verified
   64 lowercase hex digits without a prefix. Run this **once per enrollment**.
   The example refuses to overwrite an existing trust file.

   ```bash
   (
     set -euo pipefail
     : "${KEY_ID:?Set KEY_ID to the verified SPKI SHA-256 fingerprint}"
     test "$(openssl pkey -pubin -in human-public.pem -outform DER | sha256sum | cut -d' ' -f1)" = "$KEY_ID"
     install -d -o root -g root -m 0755 /etc/aiwg
     exec 9</etc/aiwg
     /usr/bin/flock -x 9
     file=/etc/aiwg/human-approvers.json
     test ! -e "$file" && test ! -L "$file" || exit 1
     tmp=$(mktemp /etc/aiwg/.approvers.XXXXXXXX)
     trap 'rm -f "$tmp"' EXIT
     host_id=$(openssl rand -hex 32)
     jq -n --arg host "$host_id" --arg key "$KEY_ID" --rawfile pem human-public.pem \
       '{schema:"aiwg.human-approvers.v1",hostId:$host,approvers:[
         {keyId:$key,publicKeyPem:$pem,purposes:["effect.decision.record"],revoked:false}
       ]}' > "$tmp"
     chmod 0644 "$tmp"
     mv -T "$tmp" "$file"
     echo "$host_id"
   )
   ```

   Give the human the resulting host ID over the independent channel. Keep
   the regular file and all ancestors root-owned and free of group or other
   write access. Never replace the directory or clone its ID onto another host.
   For **every update**, including revocation, take the same exclusive directory
   lock before reading the file. Preserve `hostId`, write a new root-owned 0644
   file in that directory and rename it over the old file before unlocking.
   Recording holds a shared lock through publication. Editing in place or
   bypassing the lock defeats this coordination.

### Shared approval contract (#5173 and #5174)

Both purposes use the same administrator policy, private replay directory and
`canonicalApprovalBytes` encoder in `src/effects/detached-human-approval.ts`.
Each plan binds the purpose, hostname (`host`), `hostId`, account, project,
approver key ID, nonce, validity window and operation details. Adoption generates
a UUIDv4 nonce. Decision recording uses 32 random bytes encoded as 64 lowercase
hex digits.

| Purpose | Create and verify | `account` | `project` and `details` |
| --- | --- | --- | --- |
| `effect.keys.adopt` | `createAdoptionApproval`, `verifyAdoptionApproval` | Object with numeric `uid` and home directory `homedir` | Registry project ID and the frozen adoption plan, providers and write paths |
| `effect.decision.record` | `createHumanApproval`, `verifyHumanApproval` | Numeric UID | Absolute workspace path and the rehearsal answers, scope, signer, input, destination and prior audit head |

The signed bytes are the canonical `aiwg.detached-human-approval.v1` envelope
in UTF-8, with object keys recursively sorted by UTF-16 code unit, array order
preserved, JSON scalar encoding, no whitespace between tokens and no trailing
newline. Non-JSON values are rejected. Sign those bytes directly with Ed25519.
The approval file is standard padded base64 of the raw 64-byte signature.

The plan's required `hostId` must match the top-level `hostId` in
`/etc/aiwg/human-approvers.json`. Encode 32 random bytes as 64 lowercase hex
digits without a prefix. Generate the ID once on the host, retain it across
key changes and pin it independently for review. Missing, malformed or mismatched IDs are refused. Regenerate and
re-sign plans made before this change. Only the explicitly listed purposes
are authorized for each key. The example enables decision recording alone.
If [detached key adoption](../cli/trust-reference.md#detached-file-key-adoption)
is already configured, update the existing policy under the same directory lock.
Keep its host ID, revocations and existing grants. To authorize one key for
both operations, list `["effect.keys.adopt", "effect.decision.record"]` on its
single entry. Each operation still requires its own signed plan.

### Plan, sign and record

From the project root, put 1–256 answers in `answers.json` (512 KiB maximum).
Use unique IDs of 1–128 ASCII letters, digits, dots, underscores or hyphens and
nonempty answer strings up to 4096 UTF-16 code units. Exclude secrets and
personal data. The plan and private host receipt retain the **full answers**.

```json
[
  {"id":"q01","answer":"Rehearse the rollback locally"},
  {"id":"q02","answer":"Skip the optional simulation"}
]
```

```sh
umask 077
aiwg effect decision plan --input answers.json > plan.json
```

Planning writes no audit records. The default destination is `audit.jsonl`.
Use `--out other.jsonl` on both plan and record to change it. Use regular
files under the project with existing parent directories. Use single-link
files and avoid symlinks below the project root. The input and audit directory
hierarchies must be owned by root or the recording account, with no group or
other write access. Plans are limited to 1 MiB, base64 approval files to
1 KiB and audits to 16 MiB. Start a fresh audit with a new plan before the
next batch would exceed the limit. Retain the old audit and its receipts. The recorder uses Linux `/proc/self/fd` for directory-relative
reads, staging and replacement. If several approvers
are eligible, pass `--approver-key-id HEX` to plan. Keep the same
`--subsystem` throughout. Keep the input unchanged until recording finishes.

Transfer the plan to the human's review machine. Review the exact ordered
answers, `effect.decision.record` purpose, restrictions, hostname, pinned host ID, numeric account
UID, absolute workspace and file paths, scope, both key IDs, prior audit head,
nonce and 15-minute validity window. Compare the head with independent records.
The human signs only after review. The following commands remove the CLI's
line ending and sign the resulting single JSON line using OpenSSL 3.

```sh
umask 077
node -e 'const fs=require("node:fs"); const s=fs.readFileSync("plan.json","utf8").replace(/\r?\n$/,""); JSON.parse(s); fs.writeFileSync("plan.bytes",s,{flag:"wx"})'
cat plan.bytes
# After review
openssl pkeyutl -sign -rawin -inkey human-private.pem -in plan.bytes -out approval.bin
openssl base64 -A -in approval.bin -out approval.sig
```

Return only `approval.sig` to the recording host.

```sh
aiwg effect decision record --plan plan.json --approval approval.sig --out audit.jsonl
aiwg effect decision verify --file audit.jsonl
```

Each entry in the returned `links` array corresponds to the answer at that
index. Supply both values to an independently authorized effect record using
`--link operatorDecisionEventId=sha256:HEX --link operatorDecisionRecordHash=sha256:HEX`.
Run `aiwg effect verify --with-decisions audit.jsonl` to check both stores.
Require `signed: true` on the decision result (under `decisions` for combined
verification). Legacy v1 chains remain readable as unsigned. Keep them separate.

### Evidence, recovery and compromise

Each JSONL row omits the answer and question ID. The opaque `prompt_id`
hashes only purpose, nonce and index. The event ID binds the index and the
digest of the canonical pair `{plan, signature}`, including the private receipt's
human signature. This keeps even a single yes/no answer bound to the signed
evidence without exposing a public answer digest. The routine signer signs the projected v1 record
(including its original hash) using DSSE PAE with payload type
`application/vnd.aiwg.operator-decision.v1+json`. The stored hash covers all
fields except itself, including the nonce, index and signature in `proof`.
Verification reconstructs every row, checks the enrolled keyring, signatures,
approval at recording time, complete ordered batches and chain links.

Protect and back up the account's `~/.config/aiwg/human-approval-state`
directory (0700, files 0600) outside the project. It holds the exact plan,
human signature and prepared records under the nonce. Verification requires
these receipts on the original host and the original project and audit paths.
The JSONL alone cannot prove human approval. Recording serializes redemption
under an account lock and saves the prepared result. It stages and syncs the
new audit, checks the prior bytes and current authority under the keyring,
registry and approver locks, rechecks expiry immediately before atomic rename,
then marks the receipt complete.

**Same-user limits.** For signed operator decisions and detached key adoption,
an unrestricted program running as the same operating-system user can use a
person's signed approval once to carry out the exact approved action. It cannot
change the action or approve a different one. Use operating-system restrictions
for programs you do not trust.

Such a program can restore older copies of local files, potentially allowing
a used approval to be used again before it expires. AIWG does not store these
records in a separate protected service. Keep keys in an owner-only directory
outside the project.

After interruption, retry the identical command. A prepared but unpublished
batch still requires unexpired approval and unchanged input. If the exact
batch is already present at the approved head, a retry can complete its
receipt after expiry without rewriting the audit, loading the signer or
requiring the original input. The prefix, signatures, recording time and
current trust must still verify. A completed nonce is refused. Preserve
incomplete or disputed evidence for administrator review. Never delete replay
state to force a retry.

On suspected compromise, stop recording and quarantine the affected evidence.
Investigate against independent checkpoints before relying on earlier batches.

- For a compromised human key, set its `revoked` flag through protected
  administration. This also fails historical verification.
- For a compromised routine signer, disable access at the provider and involve
  the host administrator to establish a trusted replacement. Registered sources
  refuse direct CLI rotation. Where rotation is supported,
  `aiwg effect keys rotate --reason compromise` records the reason and closes
  the old key’s signing window. Earlier signatures can still verify, including
  backdated records. Keep disputed batches out of use even if verification passes.

Re-establish trust independently and collect new approvals in a fresh audit.
Keep the old evidence. Signatures cannot identify
who used a stolen key. A privileged or same-account attacker can roll back
local files or the clock. Deletion of whole trailing batches may leave a valid
prefix. Checkpoint the latest head and retain receipts independently. Never
prune or re-chain signed batches.
