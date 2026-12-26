<!-- Explain every keys-status branch and hand repairs back to the operator. -->
# Signed-roles diagnostics

## Choose key protection with the person

Ask which protection level they want: a file they already hold, an existing OS
keychain, server custody, host binding, or a physical approval step. Read
`$AIWG_ROOT/docs/security/key-storage-options.md` before
recommending a source. Offer only sources available for their signing use:
file routine keys and a separate file approval key by default; adopted older
keychain keys remain supported. OpenBao transit is an advanced, optional routine
signer. File setups require no transit qualification. Public registration accepts transit and separate file
approval providers. Strict independent approvals accept file keys and qualified
Linux YubiKey 5 PIV keys. A file approval key needs a distinct file path; every
approval key needs its own provider ID and key fingerprint, current delegation
and verified writers.

Preview records using `aiwg effect keys register --workspace ABS --record-kind provider --record-file ABS --expected-registry-digest sha256:HEX --dry-run`.
For optional transit, ask: “Show me registration and explain the real qualification
probes before I run them at my terminal.” Register credential inputs first, then
an unqualified provider. Human only, in a foreground terminal:

```bash
node "$AIWG_ROOT/tools/security/qualify-transit.mjs" --workspace "$WORKSPACE" \
  --provider-ref "$PROVIDER" --subsystem job --evidence-dir "$EVIDENCE" \
  --operator "Local operator" --interactive
```

Use a protected account-owned mode-0700 evidence directory and a dormant subsystem.
The person types `qualify-transit`, reviews all seven outcomes and the ten-minute
deadline, then types `accept-qualification`. The tool saves content-addressed
public evidence and uses the existing `register --record-kind qualification`
writer; never ask the person to invent the evidence. AppRole needs nine available
SecretID uses plus later enrollment/signing uses. Hand off this command; do not
run qualification as an automated repair. Refresh the registry digest afterward.
Preview its binding with `aiwg effect keys enroll --workspace ABS --subsystem job --routine-ref ID --expected-registry-digest sha256:HEX --dry-run`.
For a separate file approval provider, preview `aiwg effect keys enroll --workspace ABS --approval-ref ID --principal ID --tier standard --delegation ID --enable-strict --all-writers-upgraded --expected-registry-digest sha256:HEX --dry-run`.
Human only: the person completes each consent handoff and refreshes the registry
digest before the next operation. Follow the key storage guide for exact public
record fields and transit evidence bound to the intended resulting resources.
New keychain entries, TPM-sealed keys, KV and password-manager sources refuse.

Use `$AIWG_ROOT/docs/security/hardware-keys/index.md` and
`$AIWG_ROOT/docs/security/hardware-keys/yubikey-piv.md` to explain
physical custody, PIN/touch, spare keys and loss. Hardware signing is available
on Linux with YubiKey 5 PIV after the person qualifies their own key on their
machine, Node and kernel. Hand off `$AIWG_ROOT/docs/guides/piv-qualification-operator.md`
as Human only; never run qualification or signing for them. Claims are scoped
to the measured setup; optional wrong-PIN, successor, historical verification
and lost-quorum exercises remain deferred (#5113). macOS/Windows are unchanged. Each approved key needs its own entry; changing the authorized key
set needs a new signed root. Break-glass needs a distinct key. Easier add/revoke
with any registered key is planned, not available. Keep the execution and human
handoff limits below.

Run `aiwg effect keys status --json` from the project. The default host-registry
check reads public metadata and never opens private keys. Explain the finding,
its effect on approval signing, and the exact next command. A worker's redacted
result is not a full diagnosis. Never claim success from key presence alone.

## Execution and handoff rules

The assistant runs only read-only checks and `--dry-run` previews. Never pass
`--authorize`, `--grant`, or `--interactive`. Never execute adopt, sign,
bootstrap or repin, even as a preview. Never read key files, inspect a secret
store, request private material, or invoke external signing software.

For each finding, print the returned `remediationArgv` (or `adoptArgv` for
adoption), shell-quoted without changing its values, labeled **Human only —
run in your own foreground terminal**. Preserve all digests and subsystem
groups. The person previews with `--dry-run` where supported, reviews and
performs consent themselves. Stop and wait, then rerun status. Do not execute
returned commands automatically: output may contain consent flags or an
incomplete command. Do not fill a missing digest, selector or fingerprint by
guessing. If only a command stem is returned, show it as the next command to
complete after inspection, not a ready-to-run repair.

To gather missing public details, run:

```bash
aiwg effect keys inspect --workspace "$WORKSPACE" --json
aiwg verify trust status --workspace "$WORKSPACE" --json
```

WORKSPACE is the absolute project path. If redacted or no next argv is present,
print `aiwg effect keys status --json` for the person at their own terminal and
stop. If an unfamiliar reason appears, print it and its detail, use the public
inspection command, and stop rather than inventing a repair.

## Host-registry states (schemaVersion: aiwg.host-key-result.v1)

Read `status`, `registryState`, `reason`, `reasonDetail`, `exitCode`,
`administrativePaths`, and the next argv together. The shared output schema
contains other operations' states; these are all states emitted by keys status:

| status | Plain explanation | Exact next command / handoff |
|---|---|---|
| `not-enrolled` | This computer has not accepted this project's signing locations. It can also mean platform refusal or a redacted worker result; read the reason first. | Print filled `adoptArgv` only for enrollment/adoption reasons; otherwise use the reason table below. |
| `no-root` | Keys are enrolled but no trust root has been accepted. The project cannot approve signed roles yet. | Print returned trust-status argv; then load steward's signed-roles journey for draft, external signature and terminal installation. |
| `ready` | Public host acceptance is current; check exitCode and administrative paths before saying approvals can be signed. | Print returned trust-status argv. Exit 0 is ready; an unusable administrative path still blocks the result. |
| `partial` | Trust is accepted, but the approval ledger has not been explicitly initialized. | Print the filled init argv for the person; it includes the expected key ID and registry digest. |
| `expired` | Policy review is overdue or accepted authority is no longer current. | For policy review print the returned config renewal preview; for expired authority use the expiry row below. |
| `pending` | A host transaction has not finished. Starting a second setup would conflict. | Print `pendingTransaction.resumeArgv` unchanged for the person; never retry it yourself. |
| `refused` | Integrity, identity, permission, tool or trust checks failed. | Print the reason-specific returned argv; use the reason table below before proposing repair. |

`registryState` is a separate dimension:

| registryState | Meaning and next action |
|---|---|
| `not-enrolled` | No accepted project record; print the adoption argv unless platform/refusal/redaction blocks it. |
| `needs-adopt` | Older key configuration, public ring or policy needs explicit adoption; print the complete adoption argv and stop. |
| `enrolled` | A project record exists; follow status and reason for trust, policy or initialization next steps. |
| `repair-needed` | Recorded identity or integrity no longer matches; print the returned rebind, repair or inspect argv. |
| `retired` | The project is permanently retired with retained history; print inspect argv and stop. Do not re-enroll over its tombstone. |

## Reasons that refine the next step

| reason or condition | Explain, then show this next command |
|---|---|
| `HOST_PROJECT_NOT_ENROLLED`, `HOST_ADOPTION_REQUIRED` | Print the filled adoption argv for terminal review. After an upgrade, keep valid current trust with `existing`; `archive-invalid` is only for invalid trust and revives no authority. A policy-refused valid root needs a signed compliant N+1; valid-root damaged state needs state repair. Follow steward's adoption branch and stop. |
| `HOST_PROJECT_ENROLLED_NO_ROOT` | Print returned trust-status argv, then route to steward setup. |
| `EXPLICIT_INIT_REQUIRED` | Print returned init argv; the person initializes the ledger using the adopted source at a terminal. |
| `HOST_PROJECT_ENROLLED` | Print returned trust-status argv; if a deadline warning is present, plan renewal before it passes. |
| `HOST_PROJECT_RETIRED` | Print returned inspect argv; retirement and its authority history are permanent. |
| `HOST_TRANSACTION_PENDING` | Print returned resume argv with transaction ID; human-only terminal recovery. |
| `HOST_PROJECT_REBIND_REQUIRED`, `HOST_SELECTOR_REBIND_REQUIRED`, identity/artifact-root/selector mismatches | The recorded project or provider location changed. Print returned rebind preview with its exact identity and digest assertions. No delete-and-recreate shortcut. |
| `NATIVE_TOOL_CLOSURE_CHANGED`, reasons containing `REPIN_REQUIRED` | A pinned helper changed. Print returned rebind stem, then `aiwg effect keys rebind --help` to complete its `--repin-tool` preview after inspecting metadata. The person reviews the changed executable; do not execute or trust it to repair itself. |
| `HOST_POLICY_PREIMAGE_CHANGED` | Captured policy bytes changed. Print returned recapture stem; the complete safe preview is `aiwg effect keys policy recapture --workspace "$WORKSPACE" --dry-run --json`. Stop for the person's policy review and apply. |
| `HOST_POLICY_REVIEW_REQUIRED` | A policy's expiry or review age is overdue. Print the returned config renewal preview unchanged; it contains dates, target paths and expected policy digests. Never invent dates or reset trust to bypass review. |
| `HOST_ROOT_MISMATCH` | Accepted pins and live files disagree. If returned, print the exact update repair-state preview with expected root/state digests. Otherwise print inspect argv; preserve the verified root and retained history. |
| `HOST_ROOT_EXPIRED` | An expired accepted root needs an externally prepared replacement and terminal repin with the previous accepted pair and a separately checked candidate fingerprint. Print `aiwg verify trust repin --help` and stop. An expired candidate instead needs a later-expiry draft and fresh signatures; never bootstrap it or use draft-next against an expired base. |
| `ADMINISTRATIVE_PATH_UNUSABLE` | Root acceptance exists but a required maintenance path is unusable. Explain each `administrativePaths` finding; print returned trust-status argv, inspect public scopes and stop for an authorized policy/root repair under the old authority. |
| `WINDOWS_SIGNING_UNSUPPORTED` | Windows signing refuses. Print `aiwg effect keys status --json` for a supported host; do not attempt setup here. |
| `MACOS_SIGNING_NOT_QUALIFIED` | macOS signing refuses until qualified. Print the status command for a supported host; no qualification workaround. |
| `OPERATOR_ACTION_REQUIRED` or `redacted: true` | This worker cannot see the operator's setup details. Print the status command for the person's terminal and stop. |
| Any other refusal, including registry filesystem or schema errors | Explain `reasonDetail` without exposing secrets. Print returned inspect argv; preserve history and stop. Never delete registry state, lower pins or retry a consent command. |

Containers are unsupported for signing. One-person setup has no independent
check. There is no lost-root-key recovery. A terminal flag cannot bypass
`grant-required` policy. Grant creation requires native MCP confirmation;
strict approval enrollment requires an already registered distinct source,
current signed delegation and verified writers.

## Compatibility key-status report (schema: aiwg.effect.keys.status.v1)

The injected-store compatibility path in key-status.ts reports `keys[]` instead
of host-registry state. Do not force that path or open its store. If such a
report is supplied, explain every key entry and its trust separately. A ready
worker check key (`delivery`) cannot replace the approval key (`custom`).

| keys[].status | Plain explanation and exact next step |
|---|---|
| `ready` | This key is readable and matches its ledger when one exists. Check approval trust below; no ledger yet can mean it is created on first signing. Next: `aiwg effect keys status --json`. |
| `missing` | There is no readable key for this subsystem. For an existing ledger the person must restore its original key; never create a replacement over history. For a new ledger, show `aiwg effect keys init --subsystem custom --dry-run` for approval setup, then use host status and its terminal handoff. |
| `can't read` | The key, provider, keyring or staged key cannot be used. Explain the supplied cause using the cause table below; next public check: `aiwg effect keys inspect --workspace "$WORKSPACE" --json`. |
| `not the active key` | Stored and active ledger keys differ, or the active key is outside its validity window. The person must restore the verified active key or review rotation. Next: `aiwg effect keys rotate --help`. Rotation has no dry-run support; the person reviews the reported subsystem and handles rotation outside the assistant. Never rotate automatically. |
| `rotation not finished` | A next key is staged and rotation has not completed. Print `rotation.finishCommand` as human-only, preserving its reported subsystem; next assistant check: `aiwg effect keys rotate --help`. Do not add an unsupported dry-run flag. Stop for the operator. |

| shortCause | Explain and next command / human action |
|---|---|
| `wrong permissions` | The file allows other accounts access. Print the exact shell-quoted `chmod 600` command from cause for the person; never read the file or change permissions yourself. Then rerun status. |
| `symbolic link`, `not a regular file` | The location is unsafe. The person restores the verified original as a regular file or corrects effects.keyProvider.path; next: public inspect command above. |
| `empty file`, `missing file` | Restore the original for an existing ledger; only a new ledger uses the init preview above. |
| `access denied` | The person checks ownership and parent-directory access; next: public inspect command above. |
| `invalid key provider` | The person corrects effects.keyProvider in aiwg.config; next: public inspect command above. |
| `keychain unavailable` | The person unlocks the system keychain outside chat; next: status again. |
| `invalid private key` | The person restores the correct original key; next: status again. Never ask to see it. |
| `invalid keyring` | Restore a verified public ledger keyring, preserving history; next: public inspect command above. |
| `staged key unreadable` | Explain the nested cause; the person restores the staged key or resolves its provider, then reruns status. |

| trust.status | Meaning and next step |
|---|---|
| `trusted` | Current delegation allows the reported tiers, repositories and expiry. Quote those bounds, not blanket authority. Next: trust status command above. |
| `not trusted` | No matching key or current approval delegation, possibly for the selected repo. Next: trust status, then steward's externally signed delegation journey; stop for native grant creation. |
| `revoked` | This approval key was revoked at revokedAt. Stop using it; show rotation help above and require root-authorized replacement. Never undo the revocation. |
| `unknown` | Authority cannot be established. Explain reason using the table below; do not treat it as untrusted permission to start again. |

| trust.reason for unknown | Explanation and next command |
|---|---|
| `no trust file set up yet`, `no pinned trust state set up yet` | Trust is not pinned; next: trust status, then steward setup after checking for retained accepted history. |
| `the trust file is unreadable, invalid, or does not match its recorded state`, `the trust file does not match its recorded state` | Public trust cannot be verified; next: trust status and public inspect. Preserve the accepted root for state repair. |
| `the trust file has expired` | Next: repin help above for an expired accepted root; candidate expiry requires fresh signatures instead. |
| `the trust file is not valid yet` | Wait for its validity window or restore authenticated time; next: trust status. Never lower trusted time. |
| `the approval key is not readable` | Resolve the key cause without reading it; next: public inspect. |

If `sharedKeyNote` is present, explain that approval and worker ledgers share
a configured file. Report its suggested config fields for operator review;
do not silently separate keys or erase the active bindings.

Sources: `src/effects/key-status*.ts`, `src/effects/host-registry/status*.ts`,
`schemas/effects/HostKeyRegistry.v1.schema.json` ($defs.output),
`$AIWG_ROOT/docs/security/artifact-trust-operations.md`, `$AIWG_ROOT/docs/cli/trust-reference.md`.
