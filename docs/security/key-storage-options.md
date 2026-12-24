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
| File you point AIWG at: “here is my key” | **Available for new setups.** Supply an existing file and adopt its location. | Private file permissions limit access by other accounts. | Software running as you can read or copy it. The signing process receives the private key. | You want the simplest supported local setup and can protect the account and backups. |
| OS keychain | **Adopted-only.** Existing keys from an older install can be adopted. New entries are refused until qualified. | The system secret store holds the key instead of a loose file. | An unlocked store or software with your account's access may expose it. AIWG loads the private key to sign. | You already have an eligible keychain key and want to preserve it while upgrading. |
| OpenBao transit signer | **Available for signing with an already registered, qualified provider.** The public CLI cannot register or enroll a new transit provider in this release. | Transit means the server signs the message; the private key stays on that server. | Stolen signing credentials can authorize signatures within their server policy. Server compromise and outages remain risks. | Your operator already manages a qualified OpenBao signer and its access policy. |
| TPM-sealed key | **Planned and not yet qualified; refused today.** | A Trusted Platform Module (TPM) binds an encrypted key to the expected host and selected boot-state checks. | After unsealing, the private key enters the signing process. This does not require a person's touch. | Consider it for host-bound storage after qualification; use an available source today. |
| Hardware key: YubiKey PIV | **Planned and not yet qualified; refused today.** Released builds keep `HARDWARE_SIGNING_QUALIFIED` false until a separate release change enables it. | The private key stays on the token. PIN and touch authorize each approval. | A compromised host can present a misleading request. Loss can remove access permanently. | You want physical confirmation for approvals and can manage spare keys. Read the [hardware overview](hardware-keys/index.md). |

The statuses describe different signing uses. **Strict independent approvals
currently accept file keys only** among available sources. The hardware adapter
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
then complete the required terminal consent. For a fresh root, follow the
[one-person root walkthrough](artifact-trust-operations.md#create-a-root-for-one-person).
`keys init` initializes an absent ledger using an adopted source; it does not
register a separate strict approval key. Strict enrollment needs that distinct
file provider to be registered already; this release has no public file-provider
registration command. Ask your operator to check that prerequisite.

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

### Use an existing qualified OpenBao transit signer

> Check whether this host already has a qualified OpenBao transit signer. Show
> me its public key pin and policy limits without opening its credentials.

1. Have the operator confirm the registered provider, accepted qualification,
   pinned key version and server access policy. A working OpenBao server alone
   is insufficient.
2. Keep signing access separate from other service identities. The server key
   must be non-exportable, not derived, and disallow plaintext backup.
3. Check the current binding with `aiwg effect keys inspect --workspace "$WORKSPACE" --json`.
   Preserve its public pin and history. Use the existing operator procedure for
   that installation; do not hand-edit the host registry.

There is no confirmed public CLI path here to create a new transit binding.
Unqualified providers refuse. See [transit requirements](../cli/trust-reference.md#openbao-transit-signing)
for policy, credential handling and failure reasons.

### Plan for TPM or a hardware key

> Explain what a TPM or hardware key would add to my setup. Keep my current
> signing source until the option is qualified and supported for my use.

Do not provision a TPM credential for AIWG as a working setup today. The planned
profile requires the expected host, account, credential name and boot-state seal;
a less restrictive blob is not accepted. Operators can read the
[TPM reference](effect-key-sources.md) for those constraints.
For device requirements, approval behavior and loss planning, use the
[YubiKey PIV guide](hardware-keys/yubikey-piv.md). Device qualification belongs to
the separate [operator runbook](../guides/piv-qualification-operator.md).
