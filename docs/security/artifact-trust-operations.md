# Operate artifact trust roots

> Help me set up or update this project's trust root. Show me who can approve
> which work, the signing steps and the fingerprint checks before I accept it.

Choose custody in [key storage options](key-storage-options.md) and [hardware keys](hardware-keys/index.md).

Set up a trust root when you want to control which keys may approve roles.
The root is a signed policy file. A **custodian** is a person responsible for
a root signing key. A **quorum** is the required number of distinct custodian
groups whose keys must sign. Labels and signatures do not prove that different
people hold the keys.

Keep a backup of each root private key somewhere other than this computer.
If you lose enough of them, you need a new trust root and new role approvals.
For a key that cannot be exported, retain enough separately held root members
to meet the quorum after a device is lost.

One person on one computer is allowed. There is **no independent check** in
that setup. Status and verification say `No independent check.` Even with
several custodian labels, AIWG cannot prove independent custody or people.

## Check whether you can start

Use a Linux host with supported local disk storage for signing. Windows
signing is not supported. macOS signing refuses until it is qualified.
Containers are not supported for signing. Public inspection and verification
remain available; they do not establish local signing authority.

Run this read-only check in the project:

```bash
aiwg effect keys status --workspace "$WORKSPACE"
```

`WORKSPACE` means the absolute project path. In the examples below, `PUBLIC`
is an existing private staging directory outside `.aiwg/security`, and
`EXPIRES_AT` is an explicit UTC expiry chosen by you. Set those shell variables
before running commands. Use an expiry that leaves time for planned rotation.
Do not copy a digest from this guide into a live acceptance command.

The clean-project capture began with status:

<!-- capture: clean.txt / fresh status -->
```text
This project can't sign approvals: approve the existing key locations on this computer with the adoption command below.
No independent check.
...
```

Draft creation needs enrolled public approval-key metadata. Follow the complete
adopt command printed by status: preview it with `--dry-run`, then repeat it
with `--interactive` in a foreground terminal. With no trust history, status
selects `--trust none`. The clean capture used a throwaway software approval
key outside the project and followed that printed command through a real
pseudo-terminal. It completed adoption, external root signing and installation.
Exact typed confirmations are retained with the capture.

Starting authoring before adoption now explains the setup prerequisite:

<!-- capture: clean.txt / authoring before adoption -->
```text
This project isn't set up for signing on this computer yet.
...
```

`keys init --subsystem custom --dry-run` also gives the status not-enrolled
reason and its adopt command. Registration interfaces are described in the
[exported-source reference](effect-key-sources.md#registration-and-enrollment);
they do not create a file key or bypass a source's release gate.

Do not manufacture a host registry to bypass enrollment. The authoring
walkthrough below continues after the CLI adoption, using throwaway software
root keys. It stops at native role approval, as described below.

## Create a root for one person

Prepare the root key with an external signing tool. Give AIWG only its public
SPKI file (a standard public-key format), as PEM text or DER bytes. AIWG has no root private-key input, PIN prompt or
root-signing command. Keep the root key separate from the online approval key.

Choose the exact role YAML and its agent, repository and environment:

```bash
aiwg verify trust draft init --out "$PUBLIC/draft.json" \
  --root-key "alice=$PUBLIC/alice.pub" --custodian alice=Alice \
  --principal operator --role-file "$PUBLIC/research.yaml" \
  --agent researcher --repo example/repo --environment local \
  --expires-at "$EXPIRES_AT" --dry-run
```

Review the preview, then repeat without `--dry-run` to write the unsigned
draft. `--principal` names the enrolled online approval-key identity. With a
single root member, the threshold defaults to one. There is no independent
check when you prepare, sign and pin on the same computer.

Each role delegation names exactly one literal role digest. Different roles
may share permissions, such as reading `docs/`, but each needs its own digest
and approval. Editing the YAML, including comments, changes the role digest.
A root does not approve an agent assignment by itself.

## Use several custodians

Use separately held keys if you want a lost device or compromised person to
leave other custodians able to act. Add each public key and label and choose
an explicit threshold. For example:

```bash
aiwg verify trust draft init --out "$PUBLIC/team-draft.json" \
  --root-key "alice=$PUBLIC/alice.pub" --custodian alice=Alice \
  --root-key "bob=$PUBLIC/bob.pub" --custodian bob=Bob --root-threshold 2 \
  --principal operator --role-file "$PUBLIC/research.yaml" \
  --agent researcher --repo example/repo --environment local \
  --expires-at "$EXPIRES_AT"
```

Here both custodian groups must sign. Every initial member must also supply a
signature proving key possession, even if the chosen threshold is lower than
the number of members. AIWG refuses duplicate keys and near-duplicate labels
that differ only in case or edge spaces. Do not use spelling changes to claim
independence. Each signer must compare their own public fingerprint before
signing.

## Inspect and sign the exact bytes

Inspect the draft before sending it to custodians. Export only after checking
the role, repository, environment, expiry, members and authority:

```bash
aiwg verify trust inspect --file "$PUBLIC/draft.json" \
  --role-file "$PUBLIC/research.yaml"
aiwg verify trust export-signing-bytes --draft "$PUBLIC/draft.json" \
  --out "$PUBLIC/payload.bin"
aiwg verify trust inspect --signing-bytes "$PUBLIC/payload.bin"
```

Bytes-mode inspection describes only that signed body. It cannot authenticate
an agent assignment from unsigned draft notes or show a final-file pin.
Use `--show-scopes` for detailed scopes and `--json` for signature progress.

Sign `payload.bin` itself, with no added newline. The payload digest identifies
these signing bytes; it is different from the final root-file fingerprint.
For an external Ed25519 software key, the captured signing command was:

```bash
openssl pkeyutl -sign -rawin -inkey "$PUBLIC/alice.key" \
  -in "$PUBLIC/payload.bin" -out "$PUBLIC/alice.sig"
```

For P-256, the external tool must produce a SHA-256 DER signature. Attach it
with `p256-der`; Ed25519 uses `ed25519-raw`. Raw P-256, FIDO assertions and
SSHSIG containers are not accepted. This capture used software Ed25519 keys;
for the device procedure, see [YubiKey PIV](hardware-keys/yubikey-piv.md).

Attach the signature with the bare payload SHA-256 reported by export:

```bash
aiwg verify trust attach-signature --draft "$PUBLIC/draft.json" \
  --identity-id alice --signature-file "$PUBLIC/alice.sig" \
  --signature-encoding ed25519-raw --payload-sha256 "$PAYLOAD_SHA256" \
  --out "$PUBLIC/root.json"
```

There is no separate finalize command. Until signatures satisfy the required
quorums and member-possession checks, the output is another draft. Pass that
draft to the next attachment and use a new output filename. The completing
attachment writes the signed root. Keep the original draft and payload.

Inspect the signed file again:

```bash
aiwg verify trust inspect --file "$PUBLIC/root.json" \
  --role-file "$PUBLIC/research.yaml"
```

The capture reported the following. `<EXPIRY>` and `<SHA256>` are substituted
date and digest placeholders; `...` omits complete lines:

<!-- capture: authoring.txt / signed file inspection -->
```text
  Key "operator" may approve role "research" in "example/repo" ("local") until <EXPIRY>.
Role digest: sha256:<SHA256>
The approved role may read and search within "docs", "docs/*".
No agent approval is installed by this trust file. Each agent needs its own approval.
Trust file fingerprint: sha256:<SHA256>
Check the final file fingerprint through a separately trusted route before accepting it.
...
No independent check.
...
```

## Install the root and approve a role

Accept the root only after checking its final-file fingerprint through a
trusted route. If you use the same computer, there is no independent check.
Signed-root inspection prints a bootstrap preview command with the observed
registry digest and a placeholder for the separately checked fingerprint. It
leaves first-enrollment acknowledgements for the operator because no accepted
administrative authority exists yet. Pin-source flags belong to repin, and bootstrap does not
accept them.

For an enrolled project with no live root or state, inspect host metadata,
then preview the installation using its current registry digest:

```bash
aiwg effect keys inspect --workspace "$WORKSPACE" --json
aiwg verify trust bootstrap --workspace "$WORKSPACE" \
  --root "$PUBLIC/root.json" --fingerprint "$ROOT_SHA256" \
  --expected-registry-digest "$REGISTRY_DIGEST" \
  --first-enrollment --ack-first-enrollment-no-admin --interactive --dry-run
```

The preview is not consent. It summarizes the root fingerprint, version,
custodians and delegations, and prints the exact command to apply it. Use
`--json` to see the full plan. The clean capture included:

<!-- capture: authoring.txt / install preview -->
```text
Will install trust root v1.
Root fingerprint: sha256:<SHA256>
...
One-person root: there is no independent check.
No independent check.
...
```

Repeat without `--dry-run` in a foreground terminal. Review the displayed plan
and type the requested confirmation. The clean pseudo-terminal capture
completed that step:

<!-- capture: authoring.txt / install completion -->
```text
  › HOST_TRANSACTION_COMPLETED
No independent check.
```

Installation publishes the root, state and host acceptance together. Do not
copy files into place or edit stored digests. Where an administrative ceiling
is configured, the candidate must leave usable paths for trust, policy and
key maintenance. A root cannot authorize its own installation.

After installation, run status and use the native role approval form described
in [signed access roles](../authorization-roles.md#review-and-approve).
There is no CLI flag that creates that human approval: `roles compile` consumes
an existing native-confirmed grant. The clean capture completed ledger
initialization and previewed the role. Compilation still needs an existing
native-confirmed grant; a CLI flag cannot create human acceptance.

## Enable strict independent approvals

Use an already registered separate file approval key and delegate its principal
in the accepted root. Check the [source setup limits](key-storage-options.md#use-a-file-key),
then preview:

```text
aiwg effect keys enroll --workspace ABS --principal ID --tier standard
  --approval-ref ID --delegation ID --enable-strict --all-writers-upgraded
  --expected-registry-digest sha256:HEX --dry-run --json
```

Upgrade AIWG writers and restart stale processes; review `review.plan.strictActivation.inventory` in the dry-run. Unknown writers or damaged history refuse
activation. Review the exact sorted `reapprovalRequired` rows:
`[{"grantId":"ID","effectId":"sha256:HEX","writer":"cli","reason":"legacy-format"}]`.
Each listed grant needs native approval again. Apply the stored `planDigest`
with `keys enroll --workspace ABS --authorize sha256:PLAN`, or use foreground
`--interactive` consent where the existing administrative policy permits it.

Activation commits host policy, approval tuples and one-way format floors
before issuance. Provider removal and rollback cannot restore old positive
authority. Native acceptance signs one compact approval proof with the separate
key, then routine-signs the outer record. Cancelled or failed captures save no
grant. Strict grants export as bundle v2; offline verification requires an
independently pinned root and explicit strict policy. See the
[enroll flags](../cli/trust-reference.md#enable-strict-approvals).

## Rotate before expiry

Prepare **N+1**, meaning the next consecutive root version after the current
version N. Do not skip a version. To replace Alice's root member with Bob:

```bash
aiwg verify trust draft next --workspace "$WORKSPACE" \
  --out "$PUBLIC/next-draft.json" --change rotate-root-key \
  --old-root-key-id alice --root-key "bob=$PUBLIC/bob.pub" --custodian bob=Bob \
  --expires-at "$EXPIRES_AT"
```

Export and inspect as before, adding `--workspace "$WORKSPACE"` to export and
attachment commands. Sign the same next-root payload with the old and new
quorums. Newly joining members must sign even if another member meets both
thresholds. Retired identities stay in history.

Preview the live update with checked current pins, then apply through the
host's required terminal or administrative approval path:

```bash
aiwg verify trust update --workspace "$WORKSPACE" --next "$PUBLIC/next-root.json" \
  --fingerprint "$NEXT_ROOT_SHA256" --expected-registry-digest "$REGISTRY_DIGEST" \
  --expected-installed-root-sha256 "$OLD_ROOT_SHA256" --dry-run --json
```

A host marked `grant-required` requires authorization under the old accepted
policy. A terminal flag cannot bypass it. Use the exact stored-plan apply
command after approval. If a transaction is pending, use its printed retry
command instead of preparing another plan.

For public verification state outside a project, `--current FILE --state FILE`
selects the state-only path. It requires an existing private `--archive-dir`
before replacing state. It does not install a root for authorization. The
capture exercised that public rotation; live rotation was not committed.

## Repin an expired accepted root

Expiry advice depends on which root expired. Inspection compares the exact file
fingerprint with the project's accepted root. An expired accepted root needs an
externally prepared replacement and repin:

<!-- capture: expiry-inspection.txt / expired accepted root -->
```text
The accepted root has expired; prepare the next version externally, then repin with the previous accepted pair and a separately checked candidate.
No independent check.
Next: "aiwg" "verify" "trust" "repin" "--help"
```

An expired candidate needs a new draft with a later expiry and fresh signatures.
This also applies if it expires while an update proposal is waiting, to repin
candidates, and to `--next-root` during first adoption:

<!-- capture: expiry-inspection.txt / expired candidate -->
```text
The signed root has expired; create a new draft with a later expiry and have it signed again.
No independent check.
Next: Prepare a new candidate with a later expiry and have it signed again.
```

For a project with no accepted root, inspection points to fresh-root authoring:

<!-- capture: expiry-inspection.txt / expired first root -->
```text
The signed root has expired; create a new draft with a later expiry and have it signed again.
No independent check.
Next: "aiwg" "verify" "trust" "draft" "init" "--help"
```

Use repin only when the accepted root expired and the host still allows
terminal consent (`terminal-or-grant`). It cannot bypass `grant-required`.
It is not recovery for a lost root key.

Prepare the replacement externally: `draft next` refuses an expired base.
Keep identity history, advance the version by one, advance issuance time and
sign with every replacement root member. Check the replacement's final-file
fingerprint. Keep an exact copy of the previous live root.

```bash
aiwg verify trust repin --workspace "$WORKSPACE" \
  --previous-root "$PUBLIC/previous.json" --root "$PUBLIC/next.json" \
  --fingerprint "$NEXT_ROOT_SHA256" --pin-source same-computer \
  --ack-same-computer --interactive --dry-run
```

The captured preview exposed the bound acknowledgement in the plan:

<!-- capture: repin.txt / repin preview -->
```text
...
    "requiredAcknowledgement": "sha256:<SHA256>"
...
No independent check.
```

For a fingerprint checked elsewhere, use `--pin-source checked-elsewhere` and
omit `--ack-same-computer`. A same-computer pin has no independent check.
Review changed delegations and dropped revocations. If the preview requires
`--ack-dropped-revocations`, pass its exact digest when rerunning; this is only
a speed bump, not independent approval. Apply without `--dry-run` in a real
foreground terminal. Repin preserves channel history and trusted time, and
archives both pairs. Existing approval bindings remain by delegation ID,
even when that delegation's body changes. Review that risk explicitly.

## Adopt after upgrading

Run `effect keys status` first. It prints the filled command for this project
and the required subsystem groups. Review it, run it with `--dry-run`, then
use a real foreground terminal for `--interactive`. Adoption does not turn on
strict approvals by itself.

Choose the trust branch that matches the existing files:

| Existing trust | What to do |
| --- | --- |
| Valid, current root and matching state | Use the printed `--trust existing` command. Unchanged eligible earlier approvals stay valid; no second installation is needed. |
| Malformed, badly signed or expired root | Use the printed `--trust archive-invalid` command. It binds the exact root/state bytes or absence and an archive reason. It archives before removing the live pair, enrolls only the key and restores no approval authority. |
| Cryptographically valid, current root refused only by policy | Prepare and sign a compliant N+1 externally. Keep `--trust existing`, its predecessor pins and pair, and add `--next-root ABS --expected-next-root-sha256 HEX`. Do not use archive-invalid to bypass policy. |
| Valid current root with damaged or missing state | Use the explicit state-repair route and its state-file digest; do not discard the valid root. |

With `--next-root`, only unchanged principals and delegation bodies keep host
approval. Added or changed delegations require explicit strict enrollment. Reordering entries inside a delegation counts as changed.
This differs from repin's preservation by delegation ID.

The upgrade capture used the repository's legacy-root generator. Valid-root
adopt preview ended with this exact output:

<!-- capture: upgrade.txt / valid preview -->
```text
Earlier approvals stay valid; strict approvals remain off.
Any change to a delegation, including the order of its entries, counts as changed.
No independent check.
```

The archive-invalid preview ended with:

<!-- capture: upgrade.txt / archive preview -->
```text
...
PLAN_PREPARED
No independent check.
```

A policy-refused next-root preview identifies changed delegations that need
explicit strict enrollment before native approval.

The valid legacy-root upgrade used a real pseudo-terminal for adoption:

<!-- capture: upgrade.txt / valid adoption -->
```text
Earlier approvals stay valid; strict approvals remain off.
Any change to a delegation, including the order of its entries, counts as changed.
No independent check.
```

Invalid, expired and malformed branches were captured separately, including
archive-invalid preview and terminal adoption. No invalid legacy authority was
revived. Changed N+1 delegations still require explicit strict enrollment.

See the [flag reference](../cli/trust-reference.md#adopt-an-older-project) for
the exact grammar. Preserve the printed digest prefixes and subsystem order.

## Revoke a compromised key

Stop using the suspect signer and preserve the root, state, ledger and affected
artifacts. Append a global host-key revocation in the next signed root:

```bash
aiwg verify trust draft next --workspace "$WORKSPACE" \
  --out "$PUBLIC/revocation-draft.json" --change revoke-host-key \
  --key-id "$HOST_KEY_ID" --effective-at "$EFFECTIVE_AT" \
  --compromised-from "$COMPROMISED_FROM" --reason 'Suspected key compromise' \
  --expires-at "$EXPIRES_AT"
```

Optionally add `--compromised-until UTC`. Export, sign, attach and update as
above. A root-member key must be rotated instead. Removing a delegation is
not a substitute for recording the compromise interval.

A pure appended revocation can remove the last administrative path. Review
the availability warning. Adding other authority changes requires ordinary
administrative authorization. Recheck affected approvals and artifacts.
Revocation does not cancel an effect that is already running, and offline
verifiers cannot discover later revocations.

## Protect files and handle failures

Live trust lives at the project's fixed control paths:
`.aiwg/security/artifact-trust-root.json` and
`.aiwg/security/artifact-trust-state.json`. Payload-routing variables and
`.aiwg-location` cannot choose live authorization trust. The enrolled project,
Git directory and artifact root must still match their recorded identities.

The host registry is under the OS account's real home at
`.config/aiwg/security/key-registry.json`. Host snapshots, proposals and
transaction history live beneath that security directory. Project config,
`HOME` and `XDG_CONFIG_HOME` cannot relocate it. Keep its directories owned by
the account with mode 0700 and protected files with mode 0600. Private key files
also require mode 0600. Symlinks, hardlinked protected files and unsafe writable
ancestors refuse. Do not change the whole project tree's permissions blindly.
Public authoring writes new mode-0600 files in your staging directory and
refuses to overwrite existing names.

If time moves backwards, stop and restore authenticated time without deleting
or decreasing trusted state. Repin retains channel history and cannot erase a
clock rollback. If a mirror replays older material, retain it for investigation;
do not lower the accepted version or channel sequence. Missing offline evidence
means verification must wait for the required evidence.

There is no lost-root-key recovery in this implementation. If the surviving
quorum can still sign, rotate the lost member normally. If quorum is lost,
start a new trust root in a fresh supported installation and approve roles
again. Preserve old evidence. Windows signing is unsupported, macOS signing
is not qualified yet, and containers are unsupported for signing.

## Capture boundaries

Quoted terminal output was captured from the built CLI in isolated account and
project directories. The repository's unshipped account launcher supplied
synthetic account and filesystem identity metadata. This is test infrastructure,
not a production registry override or host qualification. The walkthrough shows the corresponding user commands. Terminal-only steps used real pseudo-terminals
and recorded typed confirmations and raw terminal bytes. These checks exercise terminal consent without qualifying the host.
Only paths, digests and dates were replaced by marked placeholders in excerpts;
omissions use `...` lines. CLI grant creation remains unavailable. Registration
is source-specific; strict enrollment requires an already registered separate key. Legacy v1 and v2 grants now require an exact match with the current layered workspace targets. Removing an ancestor layer in a non-strict project stops older grants from matching; this fails closed and requires fresh approval.
