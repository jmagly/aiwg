# Hardware keys for approvals

> Help me decide whether a hardware key fits my approval workflow. Check current
> support and explain what happens if I lose the device.

> Compare a hardware key with the signing source I use now.

A hardware key keeps its private signing key on a separate device. With the
YubiKey PIV adapter, you confirm an approval form, enter a PIN and touch the
key. PIV means Personal Identity Verification, the smart-card application on
the token. This is separate from a browser passkey or a security-key login.

**Current status:** hardware signing is planned and not yet qualified for
released builds. `HARDWARE_SIGNING_QUALIFIED` is false, so selection and strict
enrollment refuse with `HARDWARE_SIGNING_NOT_QUALIFIED`. A separate release
change must enable it; an accepted qualification report does not enable it.

## Decide whether it fits

1. Read the [key storage comparison](../key-storage-options.md). Choose an
   available source for work you need to approve today.
2. Decide who holds the device and who checks approval requests. A PIN and touch
   do not prove that different people control the root and approval keys.
3. Plan spare devices and offline root custody before relying on a token.
   A private key generated and kept on the device cannot be recovered from it.
4. Use the [YubiKey PIV guide](yubikey-piv.md) for requirements and the approval
   walkthrough. Operators use the [qualification runbook](../../guides/piv-qualification-operator.md).

## Devices and signing uses

The measured candidate is a **YubiKey 5 NFC with firmware 5.7.1** on Linux.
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

Where your setup allows it, register more than one separately held key before
one is lost. A role delegation can name several key identities. Each key needs
its own approval entry, and changing the authorized key set needs a new signed
root. Break-glass uses a different key from ordinary approvals and root members.
A spare approval key does not replace the offline root quorum.

Easier add/revoke using any registered key is planned. It is not available today.
See [multiple keys and loss](yubikey-piv.md#use-more-than-one-key) before choosing
custody arrangements.
