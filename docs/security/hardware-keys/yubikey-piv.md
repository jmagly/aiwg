# Use a YubiKey with PIV

> Check whether my YubiKey can support AIWG approvals. Show me the requirements
> and current release status before suggesting changes to the device.

> Explain the approval form, PIN and touch steps. Help me plan a spare key and
> what to do if a key is lost or stolen.

PIV means Personal Identity Verification, the YubiKey smart-card application.
Use it for approval signing separately from passkeys, SSH or account login.

**Current status:** hardware signing is available on Linux with YubiKey 5 PIV
in 2026.12.7 after [qualifying your own key](../../guides/piv-qualification-operator.md)
on your machine, Node and kernel. `HARDWARE_SIGNING_QUALIFIED` is true.
Missing or changed qualification and measured-input mismatches still refuse.
Claims are limited to the measured setup. macOS/Windows signing status is unchanged.
Optional wrong-PIN, successor, historical verification and lost-quorum exercises
remain deferred (#5113).

## Check requirements

- A supported Linux host, supported local storage and a foreground terminal.
  Windows signing is unsupported; macOS signing is not yet qualified.
  Containers are unsupported for signing.
- A YubiKey 5 with firmware 5.7 or later and an actual Ed25519 key in **slot 9c**
  for approvals. The measured device was a YubiKey 5 NFC with firmware 5.7.1.
- **PIN Always and touch Always** on the approval key. A firmware version or
  public key alone cannot pass the algorithm and policy checks.
- A separate offline root key. The measured root procedure uses **P-256 in
  slot 9a**, with PIN Always and touch Always. P-256 is not the approval key.
- A reviewed Yubico PKCS#11 library, `ykcs11`, plus `ykman` and the pinned AIWG
  helper dependencies. PKCS#11 is the interface the helper uses to talk to the
  token. Do not substitute OpenSC for the vendor library.
- A separate routine signer for everyday audit records and checkpoints, plus
  an accepted root that delegates the intended approval identity and tier.

## Prepare the device and enrollment

1. Plan custody first. Keep the approval key separate from routine signing.
   Break-glass must have a distinct key, also different from root members.
   Arrange enough separately held root members to survive a lost device.
2. Have the operator provision the slots outside AIWG using a reviewed vendor
   procedure. AIWG does not generate, import, reset or overwrite PIV keys as
   part of enrollment. Do not reset a token that holds other credentials.
   Keep PINs and management credentials out of chat, command arguments and
   environment variables.
3. Check the public device identity, slot algorithm, PIN/touch policies and
   public key fingerprint. A qualified setup needs reviewed tool records and
   a matching provider record; project configuration alone cannot enroll it.
4. Prepare and externally sign the root policy that names the approval key.
   AIWG accepts public root material and detached signatures, never the root
   private key. Follow [trust-root operations](../artifact-trust-operations.md).
5. Review strict enrollment, all writer readiness and any required reapprovals.
   Each key has its own principal and approval entry. Keep the same public key
   for that principal; rebinding the identity to a different key is refused.
6. Request a new native approval only after enrollment succeeds. Operators
   qualifying their own key use the dedicated
   [qualification guide](../../guides/piv-qualification-operator.md), which
   supplies a temporary candidate scope and records the measured setup.

### CLI for advanced users

These checks show public metadata and syntax. `WORKSPACE` is the absolute
project path. They show setup metadata; provisioning remains a separate manual step:

```bash
aiwg effect keys status --workspace "$WORKSPACE" --json
aiwg effect keys inspect --workspace "$WORKSPACE" --json
aiwg effect keys register --help
aiwg effect keys enroll --help
```

The strict enrollment preview has this shape. Use only observed public IDs and
digests, with an already registered provider and matching signed delegation:

```text
aiwg effect keys enroll --workspace ABS --principal ID --tier standard
  --approval-ref ID --delegation ID --enable-strict --all-writers-upgraded
  --expected-registry-digest sha256:HEX --dry-run --json
```

Enrollment requires a matching qualification and signed delegation. An ordinary `--routine-ref` enrollment cannot use a hardware provider.
Follow the [operator guide](../../guides/piv-qualification-operator.md) in your
real non-root account HOME with dedicated workspace and evidence directories.
Review any invalidation list before allowing account-resource changes. File keys
remain the default and require no hardware qualification.

## What an approval looks like

The titan qualification on 2026-12-25 run 11 measured this sequence:

1. Your agent prepares the exact role and assignment. The native MCP approval
   form shows the scope, digest, signer, expiry and uses. Review them before
   confirming. A chat message saying “approved” does not create a grant.
2. After confirmation, the trusted helper asks for the PIV PIN once in the
   foreground terminal, with echo disabled. Enter it there, not in chat.
3. The token blinks. Touch it once for this approval. The measured successful
   approval used **one PIN prompt and one touch**.
4. AIWG verifies the signature before saving the grant. Routine activity does
   not ask for another token touch. A new approval is a separate operation.

The native form in the qualification run expires after **180 seconds**.
Normal MCP forms default to one minute unless the server is configured for
longer; see [form timeouts](../../guides/tiered-authorization.md).
The token has a separate touch window: without a touch it stops waiting after
about **15 seconds**, reported as `TIMEOUT`. That is not a 180-second touch
window. These device observations used the YubiKey above, ykcs11 2.7.2 and
ykman 5.8; they are not guarantees for every device or host.

### Cancel or remove the key

At the PIN prompt, press Enter with an empty PIN to cancel. Cancellation at
that point never attempts a PIN login or signature. Do not enter a wrong PIN to cancel.
`CANCELLED` creates no grant. Declining the native form also saves nothing.

Pulling the key while it blinks reports `DEVICE_MISSING` and creates no grant
in the measured run. After a failure, check the result before asking for a
fresh approval. The helper does not retry or reconnect automatically.

## Use more than one key

A private key generated and kept on a hardware token cannot be recovered.
Where your setup allows it, register more than one key before you need a spare.
Use separate devices and custody appropriate to your risk.

Name both registered providers while preparing the root:

```bash
aiwg verify trust draft init --out root-draft.json \
  --root-key offline=root-public.pem --custodian offline=Operator \
  --delegation-key primary=approval-primary --delegation-key spare=approval-spare \
  --role-file research.yaml --agent researcher --repo OWNER/REPO \
  --environment local --expires-at 2027-12-25T00:00:00Z
```

Replace the provider IDs, role file and assignment inputs with your own.
The repeated flags create one delegation with both identity IDs in `keyIds`
and threshold one. Either key can act within that role's scope once the signed
root and each principal/tier approval entry are accepted. For administrative
delegations, use repeated `--admin-delegation-key ID=PROVIDER` with explicit
administrative scope; see the [draft reference](../../cli/trust-reference.md#prepare-a-first-root).
A second physical key does not gain authority merely by being plugged in. Do not reuse an old
principal for a different public key: `APPROVAL_IDENTITY_REBIND_REFUSED` blocks it.
Break-glass must use a different key from ordinary approvals and root members.

Keep the spare's separate approval entry ready and have the operator verify it
before relying on the device for recovery.

Name every key you want when you prepare the root. Adding or removing a key
later needs a **new signed root**, prepared with `trust draft next --change
replace-delegation` and the full key list, and the applicable host enrollment
or maintenance approval. Use the [root update procedure](../artifact-trust-operations.md#rotate-before-expiry).
Easier add/revoke with any registered key is planned and is not available today.

## Lost or stolen key

1. Stop using the affected identity. Keep public root, state, ledger and
   historical verification material intact. Do not delete trust state to
   bypass a refusal.
2. Use a surviving authorized key only within its existing delegation. A spare
   approval key cannot stand in for the offline root signing quorum.
3. If compromise is possible, have the root custodians append a host-key
   revocation in a new signed root, review its effective time and compromise
   interval, then install the update. Follow
   [revoke a compromised key](../artifact-trust-operations.md#revoke-a-compromised-key).
   Rotate a lost root member instead of treating it as an approval key.
4. Authorize a replacement identity through a new signed root and its own
   approval enrollment. Recheck affected grants and obtain fresh approvals
   where required. Removing a delegation alone does not record compromise.
5. If the root quorum is lost, start a fresh supported installation with a new
   root and new role approvals. Existing hardware keys have no recovery path.
   Preserve old evidence for verification with its old public anchors.

Revocation does not cancel work already running. Offline verifiers need fresh
public revocation evidence; they cannot discover later revocations by themselves.

## Troubleshoot by error code

| Code | What to do |
| --- | --- |
| `HARDWARE_QUALIFICATION_REQUIRED` | Qualify your own key on this Linux machine using the linked guide. |
| `HARDWARE_QUALIFICATION_CHANGED` | Inspect the measured tools, device, resources, Node and kernel; repeat qualification after drift. Do not edit the stored evidence. |
| `HARDWARE_BOOTSTRAP_ACCOUNT_REQUIRED`, `PIV_QUALIFICATION_ACCOUNT_REQUIRED` | Use a non-root Linux account with its real HOME, matching UID/eUID, a clean environment and protected directories under home. |
| `TIMEOUT` | The touch window or operation deadline ended. Check that no grant was saved, then request a fresh approval when ready. |
| `DEVICE_MISSING` | Check that the intended token is connected and accessible. Removal during blink saves no grant. Start a fresh request after restoring access. |
| `CANCELLED` | The operation stopped. Empty Enter at the PIN prompt cancels before token login. Request another approval only if you intend to continue. |
| `PIN_INVALID` | Stop and verify the PIN privately. The helper makes one attempt, with no automatic retry. Do not spend retries guessing. |
| `PIN_LOCKED` | Stop approval attempts. Use your operator's reviewed device procedure; AIWG cannot unlock or recover the private key. |
| `KEY_MISMATCH` | The selected key differs from the public pin. Inspect device and provider metadata; do not replace the pin to suppress the error. |
| `UNSUPPORTED_ALGORITHM` | Confirm Ed25519 support and the approval slot. P-256 in the root slot cannot substitute. |
| `MESSAGE_TOO_LARGE` | The signing request exceeds the registered limit. Have the operator inspect the request; do not split or alter an approval payload to force a signature. |
| `INTERACTION_REQUIRED` | Return to a supported native form and foreground terminal. Unattended hardware approval is unavailable. |
| `DENIED` | Ask the operator to inspect access, slot policies and terminal conditions without exposing secrets. |
| `UNAVAILABLE`, `INTERNAL`, `INVALID_REQUEST` | Preserve the sanitized result and inspect the reviewed helper/tool setup. Do not repeatedly sign to diagnose it. |

For protocol limits and the complete helper error vocabulary, see
[the signer reference](../process-signers.md). For activation and key separation,
see [strict approval invariants](../strict-approval-invariants.md).
