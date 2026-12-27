# Qualify your own YubiKey

> Help me qualify my YubiKey for AIWG approvals on this Linux computer. Check
> the requirements, prepare reviewed public tool records, and walk me through
> the terminal steps. Keep my PIN and root signing outside chat.

Ask the steward for setup or the doctor for a refusal. They can inspect public
status and explain plans. **You run qualification and signing yourself** in a
foreground terminal; the agent must not supply terminal consent or handle PINs.

File keys are the default, first-class setup and need no hardware qualification.
Hardware is an advanced option. Hardware signing is available in 2026.12.7 on Linux with YubiKey 5 PIV after
qualifying your own key on your own machine, Node and kernel. Allow **about
20 minutes**, including review. Acceptance must finish within **one hour of
starting the run**. The final prompt shows **“Accept by HH:MM”**; a late answer
cannot save a qualification. Retry with the original workspace and evidence directory,
or use a new empty workspace; the same physical approval key keeps its provider ID.

## Requirements

- A non-root Linux account with matching real/effective UID and its real HOME,
  supported local storage (ext4 or XFS), and a foreground controlling terminal.
  macOS remains unqualified; Windows and containers remain unsupported for signing.
  A separate account is optional extra isolation. No particular host/account name
  is required. Other projects in the account are allowed. Before any account write, the run lists
  qualifications that its planned resource changes would invalidate and requires
  the exact word `invalidate`. Declining leaves the registry unchanged. Headless
  runs refuse with `PIV_QUALIFICATION_WOULD_INVALIDATE`. File-key setups need no
  qualification or invalidation consent. Resource-binding narrowing is #5117.
- A YubiKey **5 series with PIV**. The measured release setup used a YubiKey 5
  NFC, firmware **5.7.1**, ykcs11 **2.7.2**, and ykman **5.8**. Firmware is recorded;
  the tool measures raw Ed25519 support instead of trusting a version threshold.
- Two preprovisioned slots: **9a P-256 for the offline root**, **9c Ed25519 for
  approvals**, both **PIN Always / touch Always**. Other distinct supported slot
  IDs may be selected with the documented flags. Choose keys intended for this
  exercise. Never reset, import, generate, overwrite token keys or alter retries
  during qualification. Arrange narrowly scoped PCSC access beforehand.
- Reviewed root-owned Python 3, ykman and Yubico's **ykcs11** module; no OpenSC,
  FIDO/SSHSIG, Ed25519 prehash or P-256 approval substitution. The shipped helper
  uses `piv-pkcs11.py`, a ctypes PKCS#11 adapter; it needs no separately imported
  PyKCS11 package. It requires pure `CKM_EDDSA` with NULL parameters and checks
  the public key before login. Helpers run with `-I -B -S`; ykman uses `-I -B`
  for distribution packages. Arrange installation/review before the run.
- A reviewed AIWG installation with its `tools/security` directory available.
  The examples use `/opt/aiwg`; substitute your installed absolute path.

On Debian/Ubuntu, these read-only checks identify the vendor packages:

```sh
apt-cache policy ykcs11
dpkg-query -W ykcs11 yubico-piv-tool libykpiv2
```

The package is `ykcs11`, not `libykcs11`. PINs, PUKs and management keys belong
only at trusted vendor/helper prompts, never in chat, argv, environment, files
or terminal transcripts. No automatic PIN retry is performed.

## Prepare dedicated directories and public tool records

Start a clean shell, preserving your actual account HOME and terminal type.
Use an absolute reviewed Node executable and AIWG installation in the PATH if
those are installed elsewhere. Do not relocate HOME or set XDG overrides,
including `XDG_RUNTIME_DIR`. Artifact overrides (`AIWG_ARTIFACTS_PATH`,
`AIWG_PROJECT_ARTIFACTS_PATH`, `AIWG_PROJECT_AIWG_DIR`) and every `GIT_*`
variable are refused; the artifact root must be exactly the workspace’s `.aiwg`.

```sh
env -i HOME="$HOME" PATH=/opt/aiwg/bin:/usr/local/bin:/usr/bin:/bin TERM="$TERM" SHELL=/bin/bash /bin/bash --noprofile --norc
umask 077
PIV_WORK="$HOME/piv-qualification-workspace"
PIV_EVIDENCE="$HOME/piv-qualification-evidence"
mkdir -m 700 "$PIV_WORK" "$PIV_EVIDENCE"
node /opt/aiwg/tools/security/qualify-piv-signer.mjs --help
```

Both directories must be canonical, owned by you, mode 0700, beneath your home,
with no writable or foreign-owned ancestors. They must be separate and cannot
contain the account security store. For a first run, `--workspace` must be
**empty and never enrolled**: no `.git`, configuration, `.aiwg-location`, effects directory,
ledger keyring or trust files, and no matching path or filesystem identity in
the host registry. Do not adopt or initialize it yourself. The run creates its
own Git repository (for checkpoints), software routine key, configuration,
adoption and custom ledger through the
existing reviewed transactions. Its routine key stays in the protected account
security store, outside project and public evidence directories. There is no reset or cleanup bypass for a used
workspace. Resume a run-owned workspace with its original evidence directory;
otherwise preserve it and choose new directories for another run.

Have the agent/operator prepare mode-0600 public `python-tool.json` and
`module-tool.json` in the evidence directory. Use the tool branch of
`schemas/effects/HostKeyRegistry.v1.schema.json`: unique IDs, canonical paths,
actual ownerUid/mode/version/digest and reviewed dependency path/digest lists.
Python's closure includes `piv-signer.py`, `piv-terminal.py`, `piv-pkcs11.py`,
the ykman entry point and reviewed runtime dependencies. The module descriptor
pins the actual `libykcs11.so` and explicit dependencies. Exactly one compatible
pair must be supplied or already registered. Never use synthetic test descriptors on a real account.
Descriptors are operator-owned executable input: preflight validates their paths,
owner, mode and digests before probing them, and those probes run before the
registration plan is reviewed. Review the descriptor and its closure first.

Each descriptor has this shape. The values below come from a measured Ubuntu
setup with the Python interpreter and `libykcs11` installed from distribution
packages; your paths, versions and digests will differ:

```json
{"id":"piv-python","path":"/usr/bin/python3.14",
 "digest":"sha256:<sha256 of the file>","version":"Python 3.14.4 (yubikey-manager 5.8.0)",
 "ownerUid":0,"mode":493,
 "dependencies":[
  {"path":"/opt/aiwg/tools/security/piv/piv-signer.py","digest":"sha256:<...>"},
  {"path":"/opt/aiwg/tools/security/piv/piv-terminal.py","digest":"sha256:<...>"},
  {"path":"/opt/aiwg/tools/security/piv/piv-pkcs11.py","digest":"sha256:<...>"},
  {"path":"/usr/bin/ykman","digest":"sha256:<...>"},
  {"path":"/usr/lib/x86_64-linux-gnu/libc.so.6","digest":"sha256:<...>"}]}
```

`module-tool.json` is the same shape with `"id":"piv-ykcs11"`, `path` set to the
real `libykcs11.so.*` file and its shared-library dependencies (for example
`libykpiv`, `libcrypto`, `libpcsclite`, `libc`). Fill each field from the
installed files, never from memory:

```sh
f=$(readlink -f /usr/bin/python3)                      # canonical path, no symlinks
echo "sha256:$(sha256sum "$f" | cut -d' ' -f1)"          # digest
stat -c '%u' "$f"                                       # ownerUid (must be 0)
printf '%d\n' "0$(stat -c '%a' "$f")"                   # mode in decimal: 0755 -> 493, 0644 -> 420
readelf -d "$(readlink -f /usr/lib/x86_64-linux-gnu/libykcs11.so.2)" | grep NEEDED   # direct dependencies
```

Repeat `readlink -f`, `sha256sum` and `readelf -d` for every dependency, so
each listed path is the real file and its own `NEEDED` libraries are reviewed.
Save both files with mode 0600 before the run.

The run registers these supplied records using the existing public writer,
showing the plan and requiring your terminal consent. For reference, its CLI is:

```text
aiwg effect keys register --workspace ABS --record-kind tool --record-file ABS
  --expected-registry-digest sha256:HEX --interactive
```

Already registered compatible tools can be reused by omitting the descriptor
files. Adding/changing account resources can invalidate existing qualifications;
review that effect before registering. The registered entry points and explicit
dependencies are hash-pinned. Transitive ykman Python packages and dynamically
loaded ykcs11 libraries rely on root ownership and nonwritable paths, **not an
exhaustive hash manifest**. Review distribution packages and recursive
`readelf -d` dependencies (including libykpiv, libcrypto and libpcsclite), loader
configuration and ownership; reject user-writable imports.

## Run the qualification

Replace the public serial and operator label with your own values:

```sh
node /opt/aiwg/tools/security/qualify-piv-signer.mjs \
  --workspace "$PIV_WORK" --device-serial 12345678 \
  --root-slot 9a --approval-slot 9c --evidence-dir "$PIV_EVIDENCE" \
  --operator 'local operator' --interactive
```

Review each displayed plan and type the exact digest requested. Read-only
preflight comes first: descriptors are validated in memory through the registration
validator and helper-argument checks; public metadata and the selected approval key
are probed without PIN/signature. After preflight, review any invalidation list
and type `invalidate` only if you accept requalifying those providers. Bootstrap
records its intended project, routine key, tools and physical workspace identity
in the printed run directory’s `workspace.json` before creating them. It reuses
an abandoned or qualified provider with the same serial/slot/SPKI instead of
creating a duplicate. Software adoption/init and registration use public writers. Its temporary authority exists only in this process's async scope,
for this provider and these resources, until the fixed one-hour deadline.
It is never a provisional record or a configuration/environment switch.

The run prints its exact absolute run directory. The offline-root phase exports
`root-body.bin` there and displays its
SHA-256. **Open a second terminal** and independently inspect those exact bytes.
Use your reviewed vendor signing procedure with slot 9a: P-256, SHA-256 exactly
once, DER output. Save **only the public DER signature** at the displayed
`root-signature.der` path, mode 0600. Never put the PIN on a command line.

One reviewed way to sign uses the `yubikit` library that ships with
yubikey-manager. Save this as `sign-root.py` outside the evidence directory:

```python
# Slot 9a is the root slot chosen by --root-slot 9a (P-256, SHA-256 once, DER).
import getpass, os, sys, warnings
warnings.simplefilter("error", getpass.GetPassWarning)  # never fall back to echo
if not sys.stdin.isatty() or not sys.stderr.isatty():
    sys.exit("A foreground TTY is required for the PIN prompt.")
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from ykman.device import list_all_devices
from yubikit.core.smartcard import SmartCardConnection
from yubikit.piv import KEY_TYPE, SLOT, PivSession

serial, run_dir = int(sys.argv[1]), sys.argv[2]
body = open(os.path.join(run_dir, 'root-body.bin'), 'rb').read()
root_pub = serialization.load_pem_public_key(open(os.path.join(run_dir, 'root.pub'), 'rb').read())
devices = [dev for dev, info in list_all_devices([SmartCardConnection]) if info.serial == serial]
if len(devices) != 1:
    sys.exit(f'Expected exactly one YubiKey with serial {serial}, found {len(devices)}.')
with devices[0].open_connection(SmartCardConnection) as connection:
    piv = PivSession(connection)
    pin = getpass.getpass('PIV PIN: ')  # echo failure raises; no fallback
    if not pin:
        sys.exit('An empty PIN is refused.')
    piv.verify_pin(pin)
    del pin
    print('Touch the YubiKey now...', flush=True)
    signature = piv.sign(SLOT.AUTHENTICATION, KEY_TYPE.ECCP256, body, hashes.SHA256())
root_pub.verify(signature, body, ec.ECDSA(hashes.SHA256()))  # stops if it does not verify
fd = os.open(os.path.join(run_dir, 'root-signature.der'), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, 'wb') as out:
    out.write(signature)
print('Signature verified and written.')
```

In the second terminal, compare the body's SHA-256 with the one the run shows,
then sign with your own serial and the exact absolute run directory printed
by this run. Set `PIV_RUN` in this second terminal; do not use a wildcard:

```sh
PIV_RUN=/home/YOUR_USER/piv-qualification-evidence/run-EXACT_ID_PRINTED_BY_RUN
sha256sum "$PIV_RUN/root-body.bin"
cd / && /usr/bin/python3 -I -B /path/to/sign-root.py 12345678 "$PIV_RUN"
```

Enter the PIN at the prompt and touch the key once. Return to the first
terminal and type `signature-ready`. Review the attached root, compare its
fingerprint and approve installation. Then review strict enrollment and writer
readiness. The qualification root is scoped to this test project; it gives no
production authority.

For the native role form, confirm the displayed scope, enter the correct PIN
once at the echo-disabled helper prompt, and touch once. Report observed counts
as `1,1`. The native form expires after 180 seconds; the token's touch window is
separate (about 15 seconds in the measured setup). The tool verifies the public
bundle offline. For the 1,024-byte boundary test, type `boundary`, enter PIN and
touch once, then report counts. The 1,025-byte request refuses without PIN.
Routine audit, checkpoint and routine-signer qualification run without token
prompts. Wire faults are tested separately.

Follow each failure prompt, confirming its native form first:

- **cancel:** press Enter with an empty PIN; do not enter a wrong PIN or Ctrl-C.
- **remove:** enter the correct PIN, then unplug before touching.
- **deadline:** enter the correct PIN, withhold touch and wait for the timeout.

Report observed counts (normally `1,0`). Reconnect only when instructed and type
`continue`. Each case must return the expected error, zero new grant IDs and
unchanged protected ledger hashes. Unexpected successes retain their committed
IDs honestly and block acceptance. Required failures stop later signing phases.

Wrong-PIN, successor, historical verification and lost-quorum exercises remain
deferred under **#5113**. They are explicit `not-run` outcomes with reasons, not
claimed passes. Optional `--test-wrong-pin-once` requires sufficient remaining
retries and separate `one-wrong-pin` consent; never test lockout. The lost-quorum
exercise is described in `run-*/lost-quorum.md` without changing real authority.

## Accept and understand the result

Review the complete report, counts and deadline, then type `accept-qualification`
within the hour. Review the final registry transaction too. The accepted report
and digest-linked record are stored in `$HOME/.config/aiwg/security/qualification/`
(0700 directory, 0600 files), and the provider receives the record reference.
Evidence is also saved under your chosen evidence directory. `host` records your
machine's short hostname and binds the qualification to it.

Exit zero means the real resolver accepts this measured provider outside the
candidate scope. Nonzero or blocked evidence grants no new qualification. Missing or
changed records, device/configuration/resource drift, Node or kernel mismatch
still refuse. Keep evidence and tool records intact; do not hand-edit a record
to bypass refusal. Requalify after changing measured inputs. Reuse the original workspace and evidence
directory to resume a run-owned workspace: ownership and routine-key exclusivity
are checked, and an installed run-owned root and strict tuple are reverified.
Partial bootstrap resources remain listed in `workspace.json` and
`bootstrap-progress.jsonl`; never delete
registry records to retry. `PIV_WORKSPACE_RECOVERY_REQUIRED` means restore the
original evidence directory and remove shared routine references through normal
reviewed writers, or inspect and retire the old workspace with `aiwg effect keys
retire` before starting in a new empty directory. `PIV_CANDIDATE_RECOVERY_REQUIRED`
requires inspecting and repairing/retiring conflicting authority through the
public writer. `PIV_TOOL_REPIN_REQUIRED` means restore the exact reviewed Python,
ykman, libykcs11 and dependency files pinned by the existing tool records.
Hardware tools have no in-place repin command: `aiwg effect keys rebind --repin-tool`
repins only the OS native credential tool. If restoration is impossible, inspect
and retire conflicting consumers and provider authority through the public writers,
then register new tool IDs and qualify a new provider. Retired workspaces require
old-authority gated reactivation.

Before adoption commits, refusal cleanup checks the workspace, routine key and
run metadata as one group. Any changed entry (including `.git/HEAD`), unrecorded
content or registry consumer retains the entire group. Read `cleanup.json` in the
run directory for every retained path and recovery steps. Inspect the changed
files, then resume with the original workspace and evidence directory while its
routine key and reviewed configuration remain intact. The retry reuses that key;
never delete individual leftovers to force a retry. If recovery is impossible,
retain evidence and retire enrolled authority through the reviewed public writers
before starting in a new empty workspace. An unchanged refused first install
removes its own entries, including newly created account directories, after
releasing its registry lock.

Workspace leases use the existing directory-lock recovery protocol: a crashed
owner proven dead on this host is reclaimed on retry. A live, remote, malformed
or otherwise uncertain owner remains in place and reports `PIV_WORKSPACE_BUSY`.
Inspect the owner and resolve its state before retrying; do not delete a lease
whose ownership is uncertain.

The disposable root expires after **24 hours**. Once it expires, retire the old
qualification workspace through `aiwg effect keys retire`, retain its evidence,
and start in a new empty workspace; an expired root cannot be resumed. If a run
is declined after strict enrollment but before qualification acceptance, the
unqualified hardware provider may leave that workspace without usable approval
authority. Resume with the original evidence while its root is valid. If that
is impossible, wait for the root's remaining validity period (up to 24 hours),
then retire the expired workspace and retry in a new empty directory. Never
remove registry records or weaken production policy to shorten that wait.

Requalification of a shared provider lists every consuming project in the
registration plan. A grant-required consumer refuses this terminal-only runner
before bootstrap with `PIV_ADMINISTRATIVE_GRANT_REQUIRED`. Each project requires its normal
`aiwg effect keys register` administrative grant step for `admin.effect-keys.write`.
This terminal-only runner cannot apply those grants: leave the existing
qualification in place and arrange administrative review. If a consumer policy
changes during a run, retain its staged evidence for review; do not attempt to
install a staged reference outside its checked candidate scope.
`PIV_INVALIDATION_SET_GREW` means a later write would invalidate a new or replaced
qualification outside the consented set; restart and review the expanded list.

Release enablement follows the 2026-12-25 titan run 11 and its independent check,
evidence `sha256:e8a522815c00150bbbff591b4b34a206fdfefb106417de91506b361c42eff00f`.
That review applies to the measured setup. Your own acceptance is not hardware
attestation or an independent review of your machine, vendor memory or custody.

## Enroll in real projects afterwards

Keep the qualification workspace as evidence. In your real project, first ask
steward/doctor to inspect the public setup and retain its existing authority:

```sh
aiwg effect keys status --workspace "$WORKSPACE" --json
aiwg effect keys inspect --workspace "$WORKSPACE" --json
aiwg effect keys enroll --help
```

Prepare the real project's routine source before qualification if it requires
new account resources: the measured resource digest includes providers and
tools. Project enrollment itself is excluded from that digest. Reuse the qualified
provider ID printed in the run's `hardware-provider.json` / public registry;
do not copy the test root or change the provider ID, slot, public key or tools.
Have custodians authorize that key/principal and actual role scope in a separately
signed production root through [trust-root operations](../security/artifact-trust-operations.md).
Each approved key needs its own principal/approval entry and matching delegation.

At your own foreground terminal, preview using the actual IDs and current
registry digest from inspect, then review the writer and reapproval inventory:

```text
aiwg effect keys enroll --workspace ABS --principal ID --tier standard
  --approval-ref ID --delegation ID --enable-strict --all-writers-upgraded
  --expected-registry-digest sha256:HEX --dry-run --json
```

Apply the reviewed plan using the exact returned command and required terminal
or administrative authorization. Existing policies still govern it; qualification
alone grants no role authority. Obtain a fresh native MCP approval afterwards.
Hardware remains approval-only; ordinary `--routine-ref` cannot select it.
For custody, spare devices and loss, read [Use a YubiKey with PIV](../security/hardware-keys/yubikey-piv.md).
