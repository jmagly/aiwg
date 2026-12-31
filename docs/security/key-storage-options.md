# Choose where to keep your signing keys

> Help me choose where to keep my approval key. Explain which protection levels
> this installation can use, and show me the setup plan before I change anything.

> Check my current signing setup. Keep my existing keys and trust history intact.

You choose where a key lives. Your [authorization policy](../guides/tiered-authorization.md)
decides what that key may approve. Moving a key does not grant it authority.
Keep offline root keys separate from online approval keys. Strict approvals also
need a key separate from routine signing, which records everyday agent activity.

## Compare protection levels

Read from least to most protection against copying or misusing a private key.
This order is a guide, not a guarantee: server access rules, host security and
physical custody still matter. A hardware key cannot tell whether you understood
an approval form.

| Key location | Current status | What it adds | What it does not protect against | When to choose it |
| --- | --- | --- | --- | --- |
| File you point AIWG at: “here is my key” | **Available for new setups.** Adopt a routine file; register a separate file for strict approvals. | Private file permissions limit access by other accounts. | Software running as you can read or copy it. The signing process receives the private key. | You want the simplest supported local setup and can protect the account and backups. |
| OS keychain | **Adopted-only.** Existing keys from an older install can be adopted. New entries are refused until qualified. | The system secret store holds the key instead of a loose file. | An unlocked store or software with your account's access may expose it. AIWG loads the private key to sign. | You already have an eligible keychain key and want to preserve it while upgrading. |
| OpenBao transit signer (advanced, optional) | **Available after qualification.** Register the transit provider and enroll it for routine signing through the public CLI. | Transit means the server signs the message; the private key stays on that server. | Stolen signing credentials can authorize signatures within their server policy. Server compromise and outages remain risks. | Your operator manages OpenBao, its qualification and a dedicated signing access policy. |
| TPM-sealed key | **Planned and not yet qualified; refused today.** | A Trusted Platform Module (TPM) binds an encrypted key to the expected host and selected boot-state checks. | After unsealing, the private key enters the signing process. This does not require a person's touch. | Consider it for host-bound storage after qualification; use an available source today. |
| Hardware key: YubiKey PIV | **Available on Linux with YubiKey 5 PIV after qualifying your own key on your machine, Node and kernel.** Claims are scoped to the measured setup; macOS/Windows unchanged. Optional exercises remain deferred (#5113). | The private key stays on the token. PIN and touch authorize each approval. | A compromised host can present a misleading request. Loss can remove access permanently. | You want physical confirmation for approvals and can manage spare keys. Read the [hardware overview](hardware-keys/index.md). |

The statuses describe different signing uses. **Strict independent approvals
currently accept file keys and qualified Linux YubiKey 5 PIV keys**. The hardware adapter
is reserved for that approval lane. OS keychain and transit are routine signing
sources, not substitutes for a strict approval key. An older keychain-backed
setup can retain its legacy approval behavior; adoption does not enable strict
approvals.

Other exported sources are also **planned and not yet qualified; refused today**:
Vault/OpenBao KV v2, 1Password service accounts, and Bitwarden. KV means a server
returns the stored private key to AIWG; it differs from transit signing.
1Password desktop has no shipped integration. New Linux native entries,
including KeePassXC, are refused because the lookup cannot prove a unique match.
Do not use a qualification record or a configuration flag to bypass these limits.
See the [exported-source technical reference](effect-key-sources.md).
A vendor signer executable can sign routine records only when already registered
and qualified. Its public registration/enrollment path is also unavailable in
this release. See [Use your own signer](process-signers.md) for the protocol and
qualification requirements.

## Choose and check before changing anything

1. Tell your agent whether you need simple local storage, an existing keychain,
   server custody, host binding, or a physical approval step. Ask it to offer
   only sources available for the signing job you need.
2. Ask it to check the project and host. Signing needs a supported Linux host
   and local storage. Windows signing is unsupported; macOS signing is not yet
   qualified. Containers are unsupported for signing.
3. Review the existing public key identity, trust root and any pending operation.
   A new location must not silently replace an existing ledger's key.
4. Follow the source-specific path below. Review the preview and perform any
   required consent in your own foreground terminal. Never send a private key,
   PIN or signing credential to your agent in chat.
5. Recheck status. Then follow [trust-root operations](artifact-trust-operations.md)
   to authorize keys and [signed roles](../authorization-roles.md) to approve work.

### Use a file key

> Help me use the signing key file I already keep outside this project. Show me
> the public identity and the adoption preview. Do not read my private key in chat.

Keep the existing key in a private directory outside the project. Private files
require mode 0600; protected directories require mode 0700 and safe ownership.
Symlinks and hardlinked protected files refuse. File permissions do not stop
software already running as you.

Set the existing `effects.keyProvider` configuration to `type: file` and its
`path` to that key's location. Do not change a live enrolled selector by editing
configuration alone. Ask status for the adoption or rebind path instead.
AIWG signing files use its Ed25519 key encoding; an arbitrary PEM file is not a
replacement. Have your operator prepare compatible material outside chat.

For advanced users, `WORKSPACE` below is the absolute project path:

```bash
aiwg effect keys status --workspace "$WORKSPACE" --json
aiwg effect keys inspect --workspace "$WORKSPACE" --json
aiwg effect keys adopt --help
```

Use the complete adoption command printed by status. Preview with `--dry-run`,
then confirm at the terminal. For routine file keys with known public identities,
you can also use [detached human approval](../cli/trust-reference.md#detached-file-key-adoption).
For a fresh root, follow the
[one-person root walkthrough](artifact-trust-operations.md#create-a-root-for-one-person).
`keys init` initializes an absent ledger using an adopted source; it does not
register a separate strict approval key. Register that independent provider with
`keys register`, then enable strict enrollment. The approval file must have a
different path, provider ID and key fingerprint from routine keys and their
history. Hardware is not required. Same-account software can still read a file key.

Prepare a mode-0600 public provider record outside the project, under private
parents, using the reviewed approval SPKI (base64 Ed25519 public DER):

```json
{"id":"approval-file","kind":"file","path":"/absolute/private/approval.key","encoding":"legacy-auto","access":"read-only","publicSpkiDer":"BASE64_SPKI","interaction":"none","qualification":null,"escrowLocations":[]}
```

`legacy-auto` here is the existing file encoding, not permission to register a
new legacy keychain. Prepare the compatible private key outside chat. Registration
reads it only after consent to verify its public pin; missing files, unsafe
permissions and mismatched keys refuse without registering the provider.

```bash
aiwg effect keys inspect --workspace "$WORKSPACE" --json
aiwg effect keys register --workspace "$WORKSPACE" --record-kind provider \
  --record-file "$PUBLIC/approval-file.json" --expected-registry-digest "$REGISTRY" --dry-run
```

Human only: review the preview and rerun that exact candidate with `--interactive`
in place of `--dry-run` in a terminal-policy workspace. Under administrative grant
policy, use the existing grant/authorize handoff. Reinspect after every committed
operation for the next registry digest. Authorize this provider's public identity
and delegation through the [root walkthrough](artifact-trust-operations.md),
selecting `--approval-ref approval-file` when drafting. Once that signed root is
accepted and every writer is upgraded, preview strict activation:

```bash
aiwg effect keys enroll --workspace "$WORKSPACE" --approval-ref approval-file \
  --principal operator --tier standard --delegation operator-standard \
  --enable-strict --all-writers-upgraded --expected-registry-digest "$REGISTRY" --dry-run
```

Review the one-way floors and reapproval list. Human only: complete the same
consent handoff, then inspect again. Strict activation does not create a role grant.

### Keep an older OS keychain key

> Check whether my existing keychain signing key can be adopted. Preserve its
> identity and earlier approvals, and explain any refusal before proposing changes.

1. Run status after upgrading. Inspect its adoption command and trust branch.
2. Preview the printed command at your terminal. Unlock the existing keychain
   there if required. Complete adoption only after checking the public identity.
3. Recheck status and follow the [upgrade walkthrough](artifact-trust-operations.md#adopt-after-upgrading).
   Do not create a new entry or manually label one as an adopted key.

Advanced users use the same status, inspect and adoption help commands above.
The `legacy-auto` encoding is reserved for adoption; it is not a new setup flag.

### Register and enroll an OpenBao transit signer

> I want the advanced OpenBao transit option. Show the public registration
> preview, then give me the qualification command to run at my terminal. Explain
> every probe and let me review the measured report before I accept enrollment.

File routine keys and a separate file approval key are the default. They require
no transit server or transit qualification. Choose this optional path only when
you already operate OpenBao and want server custody for routine signing.

The server key must be non-exportable, not derived, and disallow plaintext backup.
Keep its pinned positive key version, dedicated CA and signing credentials separate
from Jev. The private key stays on OpenBao; registration and enrollment never
export it. An operator must qualify the actual installation; a synthetic test or
passing-looking record is not that qualification.

`register --record-kind qualification` imports an **operator-attested record**.
AIWG verifies its shape and bindings, but does not verify that the measurements
happened. The foreground qualifier measures the probes; acceptance and imported
records remain the operator’s attestation. Unbound transit imports must bind the
prospective enrollment digest produced by the tool; a current unbound digest
refuses with `TRANSIT_PROSPECTIVE_BINDING_REQUIRED`.

In an adopted workspace, register protected public credential-input records and a
transit provider matching the existing HostKeyRegistry schema, initially with
`qualification:null`. Token-file auth references a protected private-file input;
AppRole references registered native inputs and retains their existing platform
refusals. Records carry locators and public pins, never token values.

```bash
aiwg effect keys register --workspace "$WORKSPACE" --record-kind credential-input \
  --record-file "$PUBLIC/transit-input.json" --expected-registry-digest "$REGISTRY" --dry-run
aiwg effect keys register --workspace "$WORKSPACE" --record-kind provider \
  --record-file "$PUBLIC/transit-provider.json" --expected-registry-digest "$REGISTRY" --dry-run
node "$AIWG_ROOT/tools/security/qualify-transit.mjs" --workspace "$WORKSPACE" \
  --provider-ref transit-file --subsystem job --evidence-dir "$EVIDENCE" \
  --operator "Local operator" --interactive
aiwg effect keys enroll --workspace "$WORKSPACE" --subsystem job --routine-ref transit-file \
  --expected-registry-digest "$REGISTRY" --dry-run
```

Complete each registration preview's human consent handoff before preparing the
next command; refresh REGISTRY with inspect after each commit. Before qualification,
create an account-owned mode-0700 EVIDENCE directory under protected ancestors.
Run the qualifier yourself in a foreground terminal: type `qualify-transit` to
start, review all seven measured outcomes and the displayed ten-minute deadline,
then type exactly `accept-qualification`. It saves content-addressed public
evidence and calls the existing `register --record-kind qualification` writer;
do not author the evidence record by hand. Refresh REGISTRY before the separate
enrollment preview. AppRole requires nine available SecretID uses for qualification,
plus uses for enrollment and later signing. There are no retries.

Qualification binds the exact
resources **after the intended dormant subsystem enrollment**, including its
routine binding, dormant list and format floor. The existing qualification import
accepts that one prospective binding; enrollment and later signing enforce the
complete resulting resource digest. Register all prerequisites first. Changes to
those resources require renewed qualification. `transit-file` above is the provider
ID in the public record, not a private key file.

Use an unconfigured selector for a newly enrolled subsystem; a configured different
provider requires the existing reviewed rebind path, and a different genesis key
requires rotation. After enrollment, inspect and explicitly initialize the absent
ledger with `aiwg effect keys init --workspace "$WORKSPACE" --subsystem job
--expected-registry-digest "$REGISTRY" --dry-run`, then complete terminal consent.
Missing qualification refuses with `TRANSIT_QUALIFICATION_REQUIRED`; stale or
failed evidence refuses with `TRANSIT_QUALIFICATION_CHANGED`. See
[transit requirements](../cli/trust-reference.md#openbao-transit-signing) for the
existing schema fields, policy and credential handling.

### Use hardware approvals or plan for TPM

> Explain what a TPM or hardware key would add to my setup. Keep my current
> signing source while reviewing the setup required for my use.

Do not provision a TPM credential for AIWG as a working setup today. The planned
profile requires the expected host, account, credential name and boot-state seal;
a less restrictive blob is not accepted. Operators can read the
[TPM reference](effect-key-sources.md) for those constraints.
Linux YubiKey 5 PIV approvals are available after qualifying your own setup.
For device requirements, approval behavior and loss planning, use the
[YubiKey PIV guide](hardware-keys/yubikey-piv.md). Device qualification belongs to
the [user qualification guide](../guides/piv-qualification-operator.md).
