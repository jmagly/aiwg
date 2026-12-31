# Trust-root command syntax

Use these commands to prepare public trust files, review them, and accept them
on this host. Start with the [operator walkthrough](../security/artifact-trust-operations.md).
This is the focused continuation of the [CLI reference](reference.md#effect).
For custody choices, see [key storage options](../security/key-storage-options.md).
For devices and approval behavior, see [hardware keys](../security/hardware-keys/index.md)
and [YubiKey PIV](../security/hardware-keys/yubikey-piv.md).

`aiwg verify trust --help` and `aiwg effect keys --help` list the public
syntax, including authoring, adoption and inspection. Subcommands accept
`--help` too. The detailed constraints below follow the argument parsers.

## OpenBao transit signing

> I want the advanced OpenBao routine signer. Explain the public registration
> and measured qualification steps, then give me commands to review at my terminal.

Transit is optional. Use file routine keys and a separate file approval key for
normal local setup; those paths need no transit qualification. After registering
protected credential inputs and a provider with `qualification:null`, run:

From a source checkout, run `npm run build:cli` first: the Node tool needs the
compiled `dist/` modules. Packaged installs already include those modules.

```bash
node "$AIWG_ROOT/tools/security/qualify-transit.mjs" --workspace "$WORKSPACE" \
  --provider-ref "$PROVIDER" --subsystem job --evidence-dir "$EVIDENCE" \
  --operator "Local operator" --interactive
```

All inputs have flags; `--help` opens no network connection. EVIDENCE must already
be account-owned mode 0700 beneath protected ancestors, outside the account
`~/.config/aiwg` tree (including security/qualification) and every workspace
`.aiwg` control tree. Resolved symlink paths cannot bypass this restriction.
For initial qualification the subsystem must be dormant. Register prerequisites first. The person types `qualify-transit` to
start and reviews the public report, hashes and ten-minute acceptance deadline.
Only the exact word `accept-qualification` accepts it. The existing
`aiwg effect keys register --record-kind qualification` prepare/authorize writer
publishes the record and its reference together. No hand-authored evidence is
needed. A declined, expired, failed or changed run cannot attach qualification.
`register --record-kind qualification` imports an **operator-attested record**.
AIWG verifies its shape and bindings, but does not verify that the measurements
happened. The foreground qualifier measures the probes; acceptance and imported
records remain the operator’s attestation. Unbound transit imports must bind the
prospective enrollment digest produced by the tool; a current unbound digest
refuses with `TRANSIT_PROSPECTIVE_BINDING_REQUIRED`.

For terminal-or-grant projects, a third confirmation asks for the full plan digest
(`sha256:...`) before the authorized transaction publishes anything.
The ordinary administrative policy still applies; this foreground tool cannot
bypass a grant-required workspace. For `grant-required`, it saves the accepted
record, exits 0 with `not-yet-registered`, and prints its path and the exact
`aiwg effect keys register --record-kind qualification` preview with `--dry-run`.
Run the preview, obtain a grant for its saved plan digest, set GRANT to that ID,
and run the printed `register --workspace ABS --grant "$GRANT"` command.
The grant selects the saved proposal; omit mutable record-file/record-kind flags
from that apply command.
For multiple consuming projects, the tool prints one native
`aiwg_authorization_grant_request` command per consumer, naming its MCP server
workspace. Run the preview once, set PLAN to its saved plan digest, and replace
the displayed delegation and finite expiry placeholders with reviewed values.
Request and confirm grants separately in every consuming project (and meet each
policy threshold), then apply `register --workspace ABS --authorize "$PLAN"`.
The grammar accepts only one `--grant` ID; `--authorize` resolves each project's
own grants without filtering all consumers by a single ID. Mixed `grant-required`
and `terminal-or-grant` consumers refuse before measurement with
`TRANSIT_MIXED_ADMIN_POLICIES`, naming each project and policy. There is no shared
authorization path for that combination; no AppRole uses are spent.
If final registration fails, the saved record path is still printed. When all
consumers use `terminal-or-grant`, the retry command uses `--interactive`.
Enrollment remains a separate preview:

```bash
aiwg effect keys inspect --workspace "$WORKSPACE" --json
aiwg effect keys enroll --workspace "$WORKSPACE" --subsystem job --routine-ref "$PROVIDER" \
  --expected-registry-digest "$REGISTRY" --dry-run
```

Refresh REGISTRY from inspect after qualification. Complete the preview's terminal
handoff before initializing an absent ledger. The qualification anticipates only
that exact dormant enrollment, including its routine binding and format floor.
Only this provider's signing dependencies affect its resource digest: its
configuration, referenced inputs/native tools, routed projects' identities,
bindings and format floors, and related refusals/tombstones. Unrelated providers,
tools, file approval keys and sibling file enrollments preserve it. The standard
strict-approval format lift preserves the exact-byte signing contract too.
Changing these dependencies, CA, runtime or kernel requires new evidence.
Rerun the same tool for requalification, selecting an already-bound subsystem.
Consent and the authorization plan name every bound project/subsystem and the
stale before-image. A missing prior record is captured as verified absence and
rechecked absent before publication; a reappearing file invalidates the plan.
Unsafe prior evidence refuses before any authentication session is spent.
A still-valid bound qualification refuses with
`TRANSIT_ALREADY_QUALIFIED`. Requalification replaces only the qualification;
routine bindings, pinned key versions and ledger history remain unchanged.

Credential-input file locators must stay outside registered signing-key files
and their private directories, including resolved symlink aliases. Registration
refuses with `CREDENTIAL_INPUT_SIGNING_KEY_COLLISION`, or
`SIGNING_KEY_CREDENTIAL_INPUT_COLLISION` in the reverse direction. Keep auth
inputs in a separate private directory; file-only setups need no credential inputs.

A host transit provider pins `origin`, `caFile`, `mount`, `key`, a positive
`keyVersion`, and the Ed25519 `publicSpkiDer`. Configure the key in OpenBao with
`type=ed25519`, `derived=false`, `exportable=false`, and
`allow_plaintext_backup=false`. Signing must be supported and the pinned
version must remain usable. Later versions do not replace the host pin.

Auth is either AppRole (registered auth mount and role, native role-ID and
SecretID input refs, TTL at most 60 seconds, reviewed use budget and policy)
or a registered private token-file input. AIWG revokes owned AppRole tokens
on disposal; it never renews or revokes borrowed tokens. Keep Jev and signing
roles separate. Routine signing sends only login, exact key metadata, exact sign
and owned revoke-self requests, with no health probe or retry. Qualification uses
the same registered client, auth, CA and timeouts for its additional fixed probes.
AppRole needs nine available SecretID uses for qualification, plus uses for
enrollment and later signing; owned tokens are revoked after each session.

Host activation requires accepted, content-addressed `transitQualification`
evidence in the existing host qualification store. It binds configuration,
registered resources, CA, Node/kernel versions, OpenBao version, and passed
real-server, exact-byte, Jev ACL, pin, TLS, cancel and audit-pair budget checks.
Unqualified providers refuse. File keys remain the default, first-class path.
Hardware is an advanced option available on Linux after
[user-run qualification](../guides/piv-qualification-operator.md). Process and
plugin sources remain subject to their own release and qualification gates.

| Outcome | Measurement required for a pass |
|---|---|
| `openbao-real-offline` | Route-specific `/sys/health?help=1` OpenAPI identifies OpenBao and a version matching `OpenBao vX.Y.Z`; runtime metadata validates non-derived, non-exportable Ed25519, no plaintext backup, pinned version present, usable against minimum encryption/decryption/available versions, and exact SPKI. No private key export. |
| `exact-bytes` | Empty, binary/newline, text and exactly 1 MiB public vectors sign and verify locally over precisely those bytes with the pinned SPKI. |
| `jev-acl-denied` | Provider auth gets HTTP 403 for a read-only export request with a deliberately invalid version, an unrelated metadata read, and idempotent `exportable=false` config. Any other status fails; no destructive probe or actual private-key export is attempted. This measures signing-identity limits; keep the separate Jev identity denied by server policy too. |
| `pinned-version` | A signature passes runtime `vault:vN`/`key_version` checks; a request for the just-observed latest+1 version explicitly refuses (400, or 500 on OpenBao v2.7.3), followed immediately by a successful pinned signature. No silent fallback. |
| `tls-ca` | Registered CA succeeds; an unrelated public throwaway CA fails during TLS before any HTTP credential bytes can be sent. |
| `cancel` | Abort after the HTTPS request is dispatched; no signature returns. Owned AppRole token revocation succeeds; borrowed token cleanup does not revoke it. |
| `audit-pair-budget` | Worst of three fresh sessions, each loading, signing two 1 MiB vectors sequentially, verifying locally and disposing. Runtime ceilings are 8000 ms total, 2000 ms load, 1500 ms per signature, with cleanup inside the total. `measuredMaxMs` must be at most 8000. |

Public reports and records are saved by content hash with mode 0600. Failed
reports remain reviewable without being accepted. No server bodies, tokens or
credential values appear in them. Tool refusal codes match `[A-Z][A-Z0-9_]+`;
exit 0 means published or explicitly staged as not yet registered, 1 means measured
failure, 2 means refusal. SIGINT cancels measurements, cleans up the owned session,
and exits with `TRANSIT_QUALIFICATION_CANCELLED` without saving partial evidence.
`TRANSIT_DORMANT_SUBSYSTEM_REQUIRED`, `TRANSIT_AUTH_USE_BUDGET_REQUIRED`,
`TRANSIT_ACCEPTANCE_WINDOW_EXPIRED`, `TRANSIT_CA_CHANGED` and
`TRANSIT_REGISTRY_CHANGED` require correcting the indicated input or repeating
the run. Files with unsafe ownership, modes or ancestors refuse before probes.

Unset every variable named by `transit-environment` for that command.
`transit-unavailable` covers 429 and server failures (503 means possibly
sealed); `transit-denied` means 403; `transit-unreachable` covers connection
failures; `transit-tls-refused` covers CA failures; `transit-timeout` and `transit-cancelled` stop the operation.
`transit-key-missing`, `transit-version-missing` and `transit-version-disabled`
are distinct. Invalid or oversized replies give `transit-malformed`; a wrong
pin/version gives `transit-integrity`. Local signature verification reports
`signer-signature-invalid`. Invalid host options give `transit-configuration`.
Diagnostics omit response text, secrets and server URLs.

The manual-only qualification integration test uses a fresh local TLS dev server,
registers and qualifies a provider, enrolls it and verifies a signature. It is
skipped without the binary variable and always skipped in CI:

```bash
AIWG_TEST_BAO=/absolute/path/to/bao nice -n 19 npx vitest run --config config/vitest.config.js test/unit/effects/qualify-transit-real.test.ts
```

The separate optional signer test also uses a fresh local dev server:

```bash
AIWG_TEST_OPENBAO_DEV=1 npx vitest run --config config/vitest.config.js test/unit/effects/transit-real.test.ts
```

Install an OpenBao binary beforehand, or preload an `openbao/openbao` image
and set `AIWG_TEST_OPENBAO_IMAGE` to its local tag. The test never pulls an
image and is skipped by default. OpenBao is the server target; Vault
compatibility is not claimed.

## Prepare a first root

```text
aiwg verify trust draft init --out FILE
  --root-key ID=PUBLIC_FILE --custodian ID=NAME
  --principal ID --role-file YAML --agent ID --repo OWNER/REPO
  --environment local|development|test|testnet --expires-at UTC
  [--root-threshold N] [--issued-at UTC]
  [--delegation-ref ID] [--delegation-expires-at UTC]
  [--host-key-id sha256:HEX] [--host-keyring-file FILE] [--approval-ref ID]
  [--workspace ABS] [--dry-run] [--json]
```

Repeat `--root-key` and `--custodian` with the same ID sets. With one member,
the threshold defaults to one. With multiple members, supply it explicitly.
Public inputs are Ed25519 or uncompressed named P-256 SPKI, as PEM or DER.
AIWG accepts no root private key. Near-duplicate custodian labels are refused.

`--principal` selects enrolled approval-key metadata. `--approval-ref` selects
prospective public metadata from an already registered provider; it does not
enroll a signer. The host-key flags only assert the selected public identity.
The delegation ID defaults to the compiled role name. Its expiry defaults to
the root expiry. Omit `--issued-at` to sample the current time.

For several keys in the same role delegation, replace `--principal` and
`--approval-ref` with a repeated `--delegation-key ID=PROVIDER` pair:

```bash
aiwg verify trust draft init --out root-draft.json \
  --root-key offline=root-public.pem --custodian offline=Operator \
  --delegation-key primary=approval-primary --delegation-key spare=approval-spare \
  --role-file research.yaml --agent researcher --repo OWNER/REPO \
  --environment local --expires-at 2027-12-25T00:00:00Z
```

Each ID is a distinct identity in the root; each PROVIDER is an already
registered provider with a valid Ed25519 public key. Existing enrolled
principal/tier bindings must match. The list is the complete `keyIds` set
for this delegation, in flag order, with threshold one: either key can act
within its scope after the root and each key's approval entry are accepted.
The draft's `hostKeyId` identifies the first listed key.

Do not combine `--delegation-key` with the singular `--principal`,
`--approval-ref`, `--host-key-id` or `--host-keyring-file` options.
Duplicate identity IDs within one list refuse with `DELEGATION_KEY_DUPLICATE`.
The same ID may appear in both the role and administrative lists when bound
to the same public key. An empty or
missing list value gives `DELEGATION_KEYS_EMPTY`; malformed identity/provider
pairs, unknown providers and invalid public identities give
`DELEGATION_KEY_IDENTITY_INVALID`. Mixed selectors or a list without its
delegation flags give `DELEGATION_KEY_OPTIONS_CONFLICT`. These are usage
refusals (exit 2), and no output file is published.

To include an administrative delegation, add:

```text
--admin-delegation-ref ID [--admin-principal ID]
[--admin-host-key-id sha256:HEX] [--admin-host-keyring-file FILE]
[--admin-approval-ref ID] [--admin-delegation-expires-at UTC]
[--admin-category CATEGORY]... --admin-resource RESOURCE...
```

The principal falls back to `--principal`. The default categories are
`admin.delegation.write`, `admin.policy.write`, and `admin.effect-keys.write`.
Repeated categories replace that default set. Resources must be explicit
control paths or registered logical host resources. Administrative scope uses
the enrolled effects project. It does not use the role's `--repo`.
With singular selectors, an administrative-only init can omit role flags,
but still needs a principal.

For several administrative keys, use repeated
`--admin-delegation-key ID=PROVIDER` instead of `--admin-principal`,
`--admin-approval-ref` and the administrative host-key assertion flags.
The same list rules and refusal codes apply. An administrative-only init
using this list refuses a bare `--principal`. A role's singular `--principal`
may still be supplied alongside a separate administrative list.

These optional sets replace the corresponding derived root ceiling:

```text
--ceiling-asset-type VALUE... --ceiling-namespace VALUE...
--ceiling-channel VALUE... --ceiling-tier VALUE...
--ceiling-category VALUE... --ceiling-repo VALUE...
--ceiling-environment VALUE... --ceiling-resource VALUE...
```

Here and below, `...` after a flag/value pair means repeat the flag for each
value. A ceiling limits child delegations; it grants no role approval itself.

## Prepare the next root

```text
aiwg verify trust draft next --workspace ABS
  --out FILE --change KIND --expires-at UTC [--issued-at UTC]
  [change-specific flags] [--dry-run] [--json]
```

Instead of `--workspace ABS`, supply **both** `--current FILE --state FILE`.
Never combine these selectors. The current root must be valid and unexpired.
Each draft makes one edit, advances the version by one, and clears signatures.

| `--change` | Flags for that edit |
| --- | --- |
| `add-delegation`, `replace-delegation` | Init's role, principal, assignment, delegation and public-key assertion flags, including repeated `--delegation-key ID=PROVIDER` as the complete key set. Add requires an absent delegation ID; replace requires an existing ID. |
| `remove-delegation` | `--delegation-ref ID`; it must exist and have no children. |
| `rotate-root-key` | `--old-root-key-id ID --root-key NEW_ID=PUBLIC_FILE --custodian NEW_ID=NAME [--root-threshold N]`; one fresh identity replaces the old member. |
| `revoke-host-key` | `--key-id sha256:HEX --effective-at UTC --compromised-from UTC --reason TEXT [--compromised-until UTC]`; a known non-root key. |
| `add-admin-delegation`, `replace-admin-delegation` | The administrative flags above, with `--admin-delegation-ref ID` and `--admin-principal ID`, fallback `--principal ID`, or repeated `--admin-delegation-key ID=PROVIDER`. |
| `change-root-ceiling` | All the ceiling dimensions above are required, even unchanged dimensions. |

Adding a delegation never silently widens the ceiling. Prepare a separate
ceiling change first if needed. Removing a delegation can invalidate earlier
grants; it does not describe a compromise window.

## Export, inspect and attach signatures

```text
aiwg verify trust export-signing-bytes --draft FILE --out FILE
  [base selector] [--dry-run] [--json]
aiwg verify trust inspect --file FILE [--role-file YAML]
  [base selector] [--show-scopes] [--json]
aiwg verify trust inspect --signing-bytes FILE
  [base selector] [--show-scopes] [--json]
aiwg verify trust attach-signature --draft FILE --identity-id ID
  --signature-file FILE --signature-encoding ed25519-raw|p256-der
  --payload-sha256 HEX --out FILE [base selector] [--dry-run] [--json]
```

A base selector is `--workspace ABS` or `--current FILE --state FILE`.
Next-root export and attachment require the same base used by the draft.
Inspection can use it to compare old and candidate facts.
`--file` accepts a draft or signed root; `--signing-bytes` accepts only the
exact canonical signed body. Choose one. `--role-file` is a file-mode display
label and must match a delegated digest. It grants no authority.

The payload digest is bare lowercase SHA-256 hex. Sign the exported bytes,
without an added newline, rather than signing their hash. Ed25519 uses a raw
signature. P-256 uses DER and SHA-256. Attachment remains a draft until the
old and new signature requirements and member-possession checks are met.
The completing attachment emits a signed root. There is no finalize command.

Outputs are new, exclusive mode-0600 files outside live trust/archive
folders. Use a new output name for each attachment. `--out -` is refused.
Inspection does not accept `--dry-run`. `--json` emits the authoring report;
inspection alone never gives local authority.

## Install, update, inspect local state and repin

```text
aiwg verify trust bootstrap --workspace ABS --root FILE --fingerprint HEX
  --expected-registry-digest sha256:HEX
  --first-enrollment --ack-first-enrollment-no-admin --interactive
  [--dry-run] [--json]
aiwg verify trust update --workspace ABS --next FILE --fingerprint HEX
  --expected-registry-digest sha256:HEX
  --expected-installed-root-sha256 HEX
  [--interactive | --grant ID | --authorize sha256:HEX] [--dry-run] [--json]
aiwg verify trust status [--workspace ABS] [--state FILE] [--json]
aiwg verify trust repin --workspace ABS --previous-root ABS --root ABS
  --fingerprint HEX --pin-source same-computer|checked-elsewhere --interactive
  [--ack-same-computer] [--ack-dropped-revocations sha256:HEX]
  [--expected-registry-digest sha256:HEX] [--dry-run] [--json]
```

Live bootstrap requires an enrolled key, an absent live pair and explicit
first-enrollment consent. Current bootstrap does **not** accept `--pin-source`
or `--ack-same-computer`; those flags belong to repin. Check the bootstrap
fingerprint separately before filling the command. Use `--json --dry-run`
to see the full plan. The text preview summarizes the root fingerprint,
version, custodians and delegations, and prints the command to apply it.

An update publishes the root, state and host acceptance together. A configured
administrative ceiling requires a grant under the old accepted policy;
`--interactive` cannot bypass `grant-required`. `--authorize` selects a stored
proposal by its digest. Do not add new candidate flags to that apply command.

Repin requires an expired accepted root and `terminal-or-grant` host policy.
It refuses under `grant-required`. The replacement must advance version and
time and retain identity history. All replacement root members must sign.
Use `--ack-same-computer` exactly when the pin source is `same-computer`.
Preview dropped revocations, then supply its exact required acknowledgement.
Repin still needs a real foreground terminal. It keeps approval bindings by
delegation ID; read the [residual risk](../security/tiered-authorization-threat-model.md#trust-root-lifecycle-threats).

Public state helpers have a separate, state-only form:

```text
aiwg verify trust bootstrap --root FILE --fingerprint HEX --state FILE
aiwg verify trust update --current FILE --next FILE --state FILE
  --archive-dir ABS [--dry-run]
```

All these public paths must be outside live control directories. Bootstrap's
state destination must be absent. Before updating public state, create an
owned private archive directory. This does not install authorization trust.
For a journal retry, use the exact returned recovery command; do not combine
retry flags with new root inputs.

## Adopt an older project

```text
aiwg effect keys status --workspace ABS [--format text|json] [--json]
aiwg effect keys inspect --workspace ABS [--format text|json] [--json]
aiwg effect keys adopt --workspace ABS --tenant TENANT --project PROJECT
  --expected-config-digest sha256:HEX --expected-registry-digest absent|sha256:HEX
  --trust existing|none|archive-invalid [trust-specific flags]
  --subsystem review [group flags] --subsystem job [group flags]
  --subsystem delivery [group flags] --subsystem custom [group flags]
  [--prepare-admin-plan ABS] [--interactive] [--dry-run] [--format text|json] [--json]
```

Use the complete command printed by status. Each subsystem appears once in
the displayed order. An active group uses `--id ID --kind file --path ABS`,
or `--id ID --kind keychain --service NAME --account NAME`. Choose exactly
one identity assertion: `--expected-keyid sha256:HEX`, `--public-key-file ABS`,
or `--confirm-loaded-key`. The last requires typing the loaded full key ID
in the foreground terminal. A dormant group contains only `--dormant` and
must have no existing ring. It grants no future signing authority.

| Trust choice | Flags and effect |
| --- | --- |
| `existing` | `--trust-root ABS --trust-state ABS --expected-root-sha256 HEX --expected-root-version N`. Accepts the unchanged valid pair and keeps eligible earlier approvals. |
| `existing` with policy repair | Add `--next-root ABS --expected-next-root-sha256 HEX`. The predecessor must be cryptographically valid and current; the signed replacement is the next consecutive root. Only unchanged principal and delegation bodies retain host approval. |
| `none` | No pair flags. All discovered live trust and retained archive history must be absent. |
| `archive-invalid` | `--trust-root ABS --trust-state ABS --expected-root-file-digest absent|sha256:HEX --expected-state-file-digest absent|sha256:HEX --archive-reason TEXT`. Archives exact invalid bytes before removing the pair. Enrollment is key-only, with no accepted root. |

For valid-root state repair, `--repair-state` additionally binds
`--expected-state-file-digest absent|sha256:HEX`. Do not archive a valid current
root to bypass policy or a state-only repair. `--prepare-admin-plan` accepts
only the existing date-renewal appendix, not arbitrary configuration changes.

Adopt has no `--grant` or `--authorize` shortcut. Use `--interactive` at a
foreground terminal or [detached approval](#detached-file-key-adoption) for
eligible file keys. Adopt remains legacy-bound. Use explicit strict enrollment
to approve changed delegations.

Adopt and live mutation flags use separate tokens (`--flag value`). Authoring
also accepts `--flag=value`. Dates are real UTC RFC3339 strings ending in `Z`.
Root/payload pins use bare lowercase hex; file/config/registry digests use
`sha256:`. Preserve the spelling printed by the CLI.

### Detached file key adoption

A trusted host process can adopt existing routine Ed25519 files without a
terminal. Signed roles remain optional. This command never creates a key or
initializes a ledger. Use an external, account-owned 0700 key directory and
0600 key files. Each active group needs an existing ring with
`--expected-keyid sha256:HEX` or a reviewed public SPKI in DER or PEM format
with `--public-key-file ABS`. Keep all four groups in the order shown above.
Use `--trust none` for positive absence or `--trust existing` for a valid,
unchanged root and state pair. Independently verify the root SHA-256 and
version before signing. Repair, renewal, replacement, archival, native stores,
strict enrollment and `--confirm-loaded-key` are outside this flow.

**Bootstrap once.** On the human's separate trusted machine, use OpenSSL 3
to generate an independent encrypted approval key. Keep the private key and
passphrase exclusively with the human. The approver key must differ from
every provider key registered on the host, including those of other projects.

```sh
umask 077
openssl genpkey -algorithm ED25519 -aes-256-cbc -out human.pem
openssl pkey -in human.pem -pubout -out human.pub
openssl pkey -pubin -in human.pub -outform DER | openssl dgst -sha256
```

Give the administrator only `human.pub`. The administrator runs the last
command again and compares all 64 lowercase hex digits through an independent
channel. On first installation, run `openssl rand -hex 32` once per host.
Use those 32 random bytes encoded as exactly 64 lowercase hexadecimal
characters for the required top-level `hostId` string in the policy. Each
signed approval must carry the same top-level `hostId` string. Record it
independently for human review. Preserve it across policy edits and generate
a new value before enabling redemption on a clone. Reusing it defeats the
cross-host check when the other host attributes match.

As root, install the following JSON at
`/etc/aiwg/human-approvers.json`. Replace all three placeholders, escaping PEM
newlines as `\n`. Keep the file root-owned at 0644 and its directories
root-owned at 0755, with no symlinks, hardlinked file or group/other write
access. Only the administrator can change this policy. No CLI or environment
setting selects a different file.

```json
{
  "schema": "aiwg.human-approvers.v1",
  "hostId": "UNIQUE_HOST_ID",
  "approvers": [{
    "keyId": "HEX",
    "publicKeyPem": "-----BEGIN PUBLIC KEY-----\nBASE64\n-----END PUBLIC KEY-----\n",
    "purposes": ["effect.keys.adopt"],
    "revoked": false
  }]
}
```

**Serialize installation and every update, including revocation.** Adoption
and decision recording share one policy. As root on Linux, take the exclusive
lock on the stable `/etc/aiwg` directory **before reading** the current policy.
Keep the directory in place. Locking the JSON file itself would lose protection
when the file is replaced.

```sh
/usr/bin/flock --exclusive /etc/aiwg /bin/bash
```

In that locked shell, inspect the current file if present. Preserve its
`hostId`, existing approvers, revocations and purpose grants. An approver
authorized for both actions can have
`"purposes": ["effect.keys.adopt", "effect.decision.record"]`.
Stage and verify a complete root-owned 0644 replacement in the same directory.
Finish the rename in the locked shell, then exit to release the lock.

```sh
/usr/bin/mv -T /etc/aiwg/human-approvers.next /etc/aiwg/human-approvers.json
exit
```

Apply and forward recovery take a shared lock on that directory after
publishing the pending journal. They recheck approval under the lock before
publishing files and immediately before the registry rename. An exclusive
update that wins the lock takes effect first. Otherwise it waits for that
commit. This protocol requires `/usr/bin/flock` and cooperating administrators.
Direct edits bypass serialization. A lock timeout leaves the journal pending.

**Prepare on the host.** Start from the complete command printed by
`aiwg effect keys status`. Replace `--interactive` and `--dry-run` with
`--plan`. Select `--approver-key-id HEX` when several keys qualify. For a
project with only a custom routine key and no previous registry, for example,

```sh
umask 077
aiwg effect keys adopt --plan --workspace "$WORKSPACE" --tenant "$TENANT" \
  --project "$PROJECT" --expected-config-digest "$CONFIG_DIGEST" \
  --expected-registry-digest absent --trust none \
  --subsystem review --dormant --subsystem job --dormant --subsystem delivery --dormant \
  --subsystem custom --id legacy-custom --kind file --path "$KEY_FILE" \
  --public-key-file "$PUBLIC_SPKI" > plan.json
```

**Review and sign once.** Transfer only the public plan to the human's
machine. Protect the file against changes during review. The signed envelope
uses UTF-8 JSON, recursively sorted object keys in UTF-16 code-unit order,
original array order, no extra whitespace and no trailing newline. Remove
the CLI's final line feed. Review the exact resulting file, including hostname,
`hostId`, account, workspace identity, operation, approver, nonce, 15-minute window,
key fingerprints, trust pins, policy inputs, final project and providers,
registry digests, journal, claim and every publication. Verify against
independent records. Decline unexpected or ambiguous changes.

```sh
umask 077
node -e 'const fs=require("node:fs"); const s=fs.readFileSync("plan.json","utf8").replace(/\n$/,""); JSON.parse(s); fs.writeFileSync("reviewed.json",s,{flag:"wx"})'
cat reviewed.json
```

After review, sign those bytes directly with Ed25519 and encode the raw
64-byte signature as standard base64. Return only `approval.sig`.

```sh
openssl pkeyutl -sign -rawin -inkey human.pem -in reviewed.json -out approval.raw
openssl base64 -A -in approval.raw -out approval.sig
```

**Apply on the trusted host.** Workers can submit proposed inputs for review.
Use an OS-enforced sandbox or a separate UID for untrusted workers even
when signed roles are disabled. Keep host keys, approval files, registry
state and the trusted installation outside worker control. AIWG refuses
worker markers and role boundaries. An unconfined process with the host
UID can clear environment markers and is indistinguishable from the
orchestrator. Any such process holding the proof can redeem the exact
signed adoption once. The proof grants no other action, signing authority
or permission to change the plan. Same-UID code with direct write access
to host state is outside this protection.

```sh
aiwg effect keys adopt --apply-plan plan.json --approval approval.sig
```

The host reconstructs the changes from live inputs, checks the signature
and file identities under lock, and exclusively claims the nonce under
`~/.config/aiwg/human-approval-state` (0700 directory, 0600 files). If a
journal is pending after interruption, repeat the apply command with
`--retry` and the same files. Before commit, retry requires live approval
and unchanged routing. If the registry already committed, retry can clear
the journal even after expiry or revocation. It verifies the exact spent
claim, host binding, frozen journal, registry and every publication without
reloading private keys or republishing files. A mismatch leaves the journal
in place. A claim spent before journal publication needs a fresh plan. Use
foreground recovery to restore a pending precommit transaction if approval
expires or is revoked. Recovery cannot roll back a committed registry.

For compromise, stop redemption, set `revoked` to true in administrator
policy, independently verify a replacement key and audit past transactions.
Revocation cannot undo committed changes. Protect the host clock and replay
state against rollback.

For detached key adoption and signed operator decisions, an unrestricted
program running as the same operating-system user can use a person's signed
approval once to carry out the exact approved action. It cannot change the
action or approve a different one. Use operating-system restrictions for
programs you do not trust.

Such a program can restore older copies of local files, potentially allowing
a used approval to be used again before it expires. AIWG does not store these
records in a separate protected service. Keep workers confined and use a
trusted installation outside their control.

## Enable strict approvals

```text
aiwg effect keys enroll --workspace ABS --principal ID --tier TIER
  --approval-ref ID --delegation ID [--delegation ID ...]
  --enable-strict --all-writers-upgraded --expected-registry-digest sha256:HEX
  [--next-root FILE --expected-next-root-sha256 HEX --expected-installed-root-sha256 HEX]
  [--interactive | --grant ID | --authorize sha256:PLAN] [--dry-run] [--json]
```

The approval source must already be a registered software/file provider with a
key distinct from every registered routine and historical key. Emergency keys
also differ from all ordinary approvals and root keys. A next root must be a signed forward update.
The inventory checks AIWG commands in MCP, hook and notify fields; unrelated
integrations, worker registrations and parallelism settings do not block activation.
Ambiguous commands refuse with their config path. Stop or restart AIWG processes
that loaded another runtime or started before the current runtime was installed. Headless requests need complete flags and an existing
authorization; missing input fails without prompting.

Review `--dry-run --json`. The result includes `planDigest` and the sorted exact
`reapprovalRequired` array: `[{"grantId":"ID","effectId":"sha256:HEX","writer":"cli","reason":"legacy-format"}]`.
Each reapproval row needs a fresh native approval. The plan also includes
`review.plan.strictActivation.inventory`, for example:

```json
[{"entry":"/project/.mcp.json#mcpServers.aiwg","runtime":"/installed/aiwg","version":"2026.12.6","state":"current","pid":null,"command":"aiwg configured writer","reason":null,"startedAt":null}]
```

Live rows include a PID and start time. A writer needing restart appears with
`state:"restart-needed"` and `reason:"STRICT_WRITER_STARTED_BEFORE_INSTALL"`
or `STRICT_WRITER_VERSION_UNSUPPORTED`. Output never includes full arguments or
environment values. Dry-run can show these rows; commit refuses with a restart
list (`STRICT_WRITER_RESTART_REQUIRED`) or unsupported configured runtime
(`STRICT_WRITER_VERSION_UNSUPPORTED`). Inventory drift requires a new plan
(`STRICT_WRITER_INVENTORY_CHANGED`). `--all-writers-upgraded` is still required.

Purged grants are excluded using the current durable reader. A purged revocation
that leaves another otherwise eligible grant undecidable refuses with
`STRICT_APPROVAL_HISTORY_UNAVAILABLE` and the affected effect IDs. Purged uses
block classification only when the reader needs the missing counts; unbounded
grants and grants already proven exhausted follow the reader's result.

Apply the stored proposal with
`enroll --workspace ABS --authorize sha256:PLAN`; omit candidate flags.

Enrollment runs the real capture preparer for each independent tuple, without
signing; `STRICT_CAPTURE_PREFLIGHT_FAILED` names the tier and capture refusal.
Grants bind the canonical complete set of governing workspace layers. Adding
or removing an ancestor config requires fresh approvals. See
[strict approval invariants](../security/strict-approval-invariants.md).

Activation publishes the host policy, tuples and format floors before any v3
grant. This is one way: removing a provider, reenrolling or rolling back cannot
restore legacy positive authority. Existing evidence remains readable and
revocations remain effective. Interrupted transactions use the exact returned
`--retry --transaction-id ID --interactive` command.
