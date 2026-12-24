# Qualify the YubiKey PIV signer on titan

> Help me review the isolated PIV qualification plan. Check the disposable
> account, preprovisioned test token and pinned tools before any device access.

For device requirements, approval behavior, spare keys and loss handling, read
[the YubiKey PIV guide](../security/hardware-keys/yubikey-piv.md).
This runbook owns the isolated operator test procedure.

Hardware signing remains release-disabled: `HARDWARE_SIGNING_QUALIFIED = false`. Selection, strict enrollment and tool resolution refuse `HARDWARE_SIGNING_NOT_QUALIFIED` outside the qualification script's exact, expiring in-process candidate scope. An operator-accepted report cannot open this switch. A separate PR must review real titan evidence before enabling production hardware signing.

Titan operator run, from a fresh disposable account. Use a reviewed build at `/opt/aiwg`, a reviewed Python/ykman/libykcs11 closure, and a dedicated disposable token with P-256 slot 9a and Ed25519 slot 9c preprovisioned by the operator, both PIN Always/touch Always. Never reset/import/generate/overwrite token keys during qualification. No production homes, key stores or agent sockets may be accessible to this account. Administrator grants narrow PCSC access for that token.

Before the isolated run, an administrator checks the installed Ubuntu packages:

```sh
apt-cache policy ykcs11
dpkg-query -W ykcs11 yubico-piv-tool libykpiv2
```

The shared-library package is **`ykcs11`**, not `libykcs11`. Review the selected vendor version and arrange its installation outside this qualification run. Do not substitute OpenSC.

As administrator:

```sh
sudo useradd --create-home --home-dir /var/lib/aiwg-piv-fixture --shell /bin/bash aiwg-piv-fixture
sudo chmod 0700 /var/lib/aiwg-piv-fixture
sudo -iu aiwg-piv-fixture
```

In that account's foreground terminal, start with a clean environment (preserve only terminal type):

```sh
env -i HOME=/var/lib/aiwg-piv-fixture USER=aiwg-piv-fixture LOGNAME=aiwg-piv-fixture PATH=/opt/aiwg/bin:/usr/local/bin:/usr/bin:/bin TERM="$TERM" SHELL=/bin/bash /bin/bash --noprofile --norc
umask 077
PIV_FIXTURE=/var/lib/aiwg-piv-fixture
mkdir -p "$PIV_FIXTURE/workspace/.aiwg" "$PIV_FIXTURE/evidence"
git init "$PIV_FIXTURE/workspace"
```

Create a separate disposable software routine identity (no token operation):

```sh
openssl genpkey -algorithm ED25519 -out "$PIV_FIXTURE/routine.pem"
openssl pkey -in "$PIV_FIXTURE/routine.pem" -outform DER | base64 -w0 > "$PIV_FIXTURE/routine.key"
rm "$PIV_FIXTURE/routine.pem"
cat > "$PIV_FIXTURE/workspace/.aiwg/aiwg.config" <<'JSON'
{"effects":{"tenant":"local","project":"piv-fixture","keyProvider":{"type":"file","path":"/var/lib/aiwg-piv-fixture/routine.key"}}}
JSON
PIV_CONFIG_DIGEST="sha256:$(sha256sum "$PIV_FIXTURE/workspace/.aiwg/aiwg.config" | cut -d ' ' -f1)"
aiwg effect keys adopt --workspace "$PIV_FIXTURE/workspace" --tenant local --project piv-fixture \
  --expected-config-digest "$PIV_CONFIG_DIGEST" --expected-registry-digest absent --trust none \
  --subsystem review --dormant --subsystem job --dormant --subsystem delivery --dormant \
  --subsystem custom --id piv-routine --kind file --path "$PIV_FIXTURE/routine.key" --confirm-loaded-key --interactive
PIV_REGISTRY_DIGEST="sha256:$(sha256sum "$PIV_FIXTURE/.config/aiwg/security/key-registry.json" | cut -d ' ' -f1)"
aiwg effect keys init --workspace "$PIV_FIXTURE/workspace" --subsystem custom --expected-registry-digest "$PIV_REGISTRY_DIGEST" --interactive
```

Prepare reviewed mode-0600 public `evidence/python-tool.json` and `evidence/module-tool.json` using `HostKeyRegistry.v1.schema.json`'s tool branch: unique IDs, canonical real paths, actual ownerUid/mode/version/digest and complete dependency path/digest lists. Python's closure must contain the sibling `piv-signer.py`, `piv-terminal.py`, `piv-pkcs11.py`, the `ykman` Python entry point, and reviewed runtime dependencies. The module closure pins the actual vendor `libykcs11.so` and its dependencies. Review these supplied descriptors against the installed build; do not register inferred dependencies or synthetic descriptors. Exactly one compatible Python/module pair is required. The script checks every pinned byte before its capability probe. The PIV helper and both terminal probes run with `python3 -I -B -S`: isolated import paths, no bytecode writes and no `site` or site-packages startup. Only the three explicitly pinned sibling scripts and the root-owned Python standard library are used. ykman requires distribution site-packages and intentionally uses `python3 -I -B` without `-S`. Its transitive Python package closure is protected by root ownership and nonwritable package paths, **not exhaustively hash-pinned**; the registered entry point is hash-pinned. Independently review the package inventory and reject user-writable imports.

Likewise, the registered `libykcs11.so` and explicit dependency descriptors are hash-pinned, while its transitive dynamic-loader closure is protected by root ownership, not an exhaustive hash manifest. Inspect `readelf -d` for the selected installed build, recursively including libykpiv, OpenSSL libcrypto, libpcsclite, libc and any additional dependencies that build declares; verify loader configuration, canonical paths and package ownership. Do not infer that the module hash pins those libraries.

Vendor login ordering is **resolved** against Yubico/yubico-piv-tool tag [`yubico-piv-tool-2.7.2`](https://github.com/Yubico/yubico-piv-tool/tree/yubico-piv-tool-2.7.2), [the tagged commit](https://github.com/Yubico/yubico-piv-tool/commit/yubico-piv-tool-2.7.2), `ykcs11/ykcs11.c` (`C_Login` and `C_SignInit`). The registered-SPKI check precedes one `CKU_USER` login, `C_SignInit(CKM_EDDSA)`, one `CKU_CONTEXT_SPECIFIC` login from the same single operator PIN buffer, and `C_Sign`. Either login failure stops immediately; an incorrect USER PIN consumes exactly one VERIFY, with no context login or retry. Cleanup attempts Logout, CloseSession and Finalize before zeroing the buffer. Touch remains ALWAYS and occurs at `C_Sign`. Synthetic shims enforce the vendor state rules; real-device qualification remains separate from synthetic checks. Arrange installation outside the qualification run.

Then:

```sh
for PIV_RECORD in python-tool module-tool; do
  PIV_REGISTRY_DIGEST="sha256:$(sha256sum "$PIV_FIXTURE/.config/aiwg/security/key-registry.json" | cut -d ' ' -f1)"
  aiwg effect keys register --workspace "$PIV_FIXTURE/workspace" --record-kind tool \
    --record-file "$PIV_FIXTURE/evidence/$PIV_RECORD.json" --expected-registry-digest "$PIV_REGISTRY_DIGEST" --interactive
done
node /opt/aiwg/tools/security/qualify-piv-signer.mjs \
  --workspace "$PIV_FIXTURE/workspace" --device-serial REPLACE_WITH_PUBLIC_SERIAL \
  --root-slot 9a --approval-slot 9c --evidence-dir "$PIV_FIXTURE/evidence" --operator titan-operator --interactive
```

Review and answer the script's foreground plans, typing their exact displayed digests. It creates a process-local candidate scope in this account only; there is no provisional qualification record. It authors a P-256 root and exact role delegation, exports public root-body bytes into `evidence/run-*/root-body.bin`, and pauses. Independently inspect the body and displayed SHA-256. Externally sign those exact bytes with slot 9a using the reviewed vendor signing workflow: SHA-256 exactly once, P-256 DER output. That workflow is installation/vendor specific; do not pass a PIN in argv or environment. Put only its public DER signature at the displayed `root-signature.der`, mode 0600. Type `signature-ready`. Review attach/inspect output, independently check the displayed root fingerprint and accept the exact root installation. Review strict enrollment inventory and writer readiness.

Answer `confirm` to the native role form. Enter the correct PIN once at the helper's echo-disabled fd-3 prompt and touch once. Report the observed counts as `1,1`. The script verifies the v3 public bundle offline. For the separate explicit 1,024-byte public boundary operation, type `boundary`, enter PIN/touch once and report `1,1`. The 1,025-byte vector must refuse without PIN. Routine file audit, checkpoint and routine signer qualification run automatically; approval loads and token signs must both be zero.

For each required failure exercise, type the displayed case name, confirm its native form, then:

- `cancel`: press Enter at the EMPTY PIN prompt; do not enter a PIN or press Ctrl-C.
- `remove`: enter the correct PIN once, then remove the disposable token before touch.
- `deadline`: enter the correct PIN once; withhold touch and wait for the bounded timeout.

Report each observed prompt/touch count (normally `1,0`); reconnect only when instructed, then type `continue`. Each case requires the expected error, zero new grant IDs and unchanged protected ledger hashes. Failed assertions stop required signing phases and prevent qualification publication. Committed IDs are retained honestly if an unexpected success occurred.

Wrong PIN is excluded unless this run was explicitly started with `--test-wrong-pin-once`. With that flag, metadata must show at least three retries remaining and the operator must type `one-wrong-pin`. Make exactly one wrong attempt, never drain retries or test lockout. Successor/history remain not-run because §9.3 defines no successor-slot flag. The lost-quorum new-install/fresh-reapproval exercise is written to `run-*/lost-quorum.md` and recorded not-run.

Review the final complete public report and type `accept-qualification`. Only then are the report and digest-linked hardware record written to `$PIV_FIXTURE/.config/aiwg/security/qualification/` (0700 directory/0600 files), and the qualification reference is attached through the existing public registry transaction. Review that final transaction too. Exit zero means the resolver accepted the resulting record inside this run’s candidate scope. After scope exit, the temporary candidate authority ends; see the current-status notice above. An evidence report and nonzero exit mean the required gate did not finish; no mock or manually edited record may unblock it. Preserve this fixture and use a fresh disposable account/workspace for another run; no automatic authority reset is supplied.

No independent hardware attestation is claimed. The pinned helper's one-shot application behavior is measured; vendor-internal memory and physical behavior still require operator/vendor review. Never install the synthetic test records on titan.

The hardware helper stays in AIWG's terminal session. It creates a separate process group for vendor work and joins the measured AIWG group only during terminal input, then returns to its own group before login. Linux `setsid()` would make `tcgetpgrp(fd3)` unavailable. Cleanup therefore kills both the helper PID and its process group; this preserves vendor descendant containment during the temporary terminal-group membership. Every byte read and the login boundary recheck the measured AIWG foreground group and the helper's own monotonic 60-second deadline, capped by the remaining operation budget. Backgrounding cancels without flushing shell input. SIGINT/SIGTERM/SIGHUP restore echo and release the checked inode lease, including when AIWG is stopped. SIGKILL cannot restore echo; a shell must restore its terminal, and a subsequent acquire conservatively recovers a provably dead process incarnation.

After the helper restores and releases its lease, a resumed old AIWG job closes its terminal descriptor without replaying its saved terminal state. The parent does not explicitly restore an obsolete snapshot over a newer prompt.
