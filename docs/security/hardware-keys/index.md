# Hardware keys for approvals

> Help me decide whether a hardware key fits my approval workflow. Check current
> support and explain what happens if I lose the device.

> Compare a hardware key with the signing source I use now.

A hardware key keeps its private signing key on a separate device. With the
YubiKey PIV adapter, you confirm an approval form, enter a PIN and touch the
key. PIV means Personal Identity Verification, the smart-card application on
the token. This is separate from a browser passkey or a security-key login.

**Current status:** hardware signing is available on Linux with YubiKey 5 PIV
in 2026.12.7 after [qualifying your own key](../../guides/piv-qualification-operator.md)
on your machine, Node and kernel. `HARDWARE_SIGNING_QUALIFIED` is true.
Missing or changed qualification and measured-input mismatches still refuse.
Claims are limited to the measured setup. macOS/Windows signing status is unchanged.
Optional wrong-PIN, successor, historical verification and lost-quorum exercises
remain deferred (#5113).

## Decide whether it fits

1. Read the [key storage comparison](../key-storage-options.md). Choose an
   available source for work you need to approve today.
2. Decide who holds the device and who checks approval requests. A PIN and touch
   do not prove that different people control the root and approval keys.
3. Plan spare devices and offline root custody before relying on a token.
   A private key generated and kept on the device cannot be recovered from it.
4. Use the [YubiKey PIV guide](yubikey-piv.md) for requirements and the approval
   walkthrough. Start with the [qualification guide](../../guides/piv-qualification-operator.md).

## Devices and signing uses

The measured release setup is a **YubiKey 5 NFC with firmware 5.7.1** on Linux.
YubiKey 5 firmware 5.7 or later is required for the Ed25519 approval profile;
the capability check must still measure the actual key and policies. Firmware
alone does not establish support. No other device is qualified by that result.
Windows signing is unsupported. macOS signing is not yet qualified. Containers
are unsupported for signing.

The approval profile uses Ed25519 in slot 9c with PIN Always and touch Always.
The separate offline root procedure uses P-256 in slot 9a. Routine audit and
checkpoint signing keep a separate software or server signer and do not request
a token touch. The adapter signs strict independent approval proofs only.

A hardware key reduces private-key copying and requires physical participation.
It cannot fix a compromised host, verify that a form is truthful, or widen your
authorization. Keep reviewing the exact role, paths, repository, expiry and
uses. [Authorization roles](../../authorization-roles.md) and
[tiered authorization](../../guides/tiered-authorization.md) explain those limits.

## Plan for more than one key

Where your setup allows it, register separately held keys before one is lost.
Prepare one role delegation with both registered providers in the public root
draft:

```bash
aiwg verify trust draft init --out root-draft.json \
  --root-key offline=root-public.pem --custodian offline=Operator \
  --delegation-key primary=approval-primary --delegation-key spare=approval-spare \
  --role-file research.yaml --agent researcher --repo OWNER/REPO \
  --environment local --expires-at 2027-12-25T00:00:00Z
```

Use your registered provider IDs and role/assignment inputs; see the
[draft reference](../../cli/trust-reference.md#prepare-a-first-root).
Either listed identity can approve within that role's scope once the signed
root and its separate approval entry are accepted. Break-glass uses a different
key from ordinary approvals and root members.
A spare approval key does not replace the offline root quorum.
Adding or removing a key later needs a new signed root. Easier add/revoke
using any registered key is planned. It is not available today.

See [multiple keys and loss](yubikey-piv.md#use-more-than-one-key) before choosing
custody arrangements.
