# Use your own signer

A vault or HSM vendor can supply an unattended Linux executable implementing
`aiwg-signer.v1`. AIWG never imports vendor JavaScript. The helper owns its key
and credentials; AIWG sends public metadata and the exact bytes to sign.
Interactive plugins refuse. Hardware terminal support is a separate adapter.

Exchange one UTF-8 JSON object per line on stdin/stdout, without banners or
logging. Every object is closed. The host generates a fresh UUID for each request.
Describe once, then sign at most once, close on stdin EOF and exit zero:

```json
{"v":1,"id":"HOST_UUID","op":"describe","config":{}}
{"v":1,"id":"HOST_UUID","ok":true,"result":{"algorithm":"ed25519","keyid":"sha256:SPKI_DIGEST","publicKey":"PADDED_BASE64_DER_SPKI","interaction":"none","maxMessageBytes":1024}}
{"v":1,"id":"NEW_HOST_UUID","op":"sign","keyid":"sha256:SPKI_DIGEST","bytes":"PADDED_BASE64_EXACT_PAE","interactionAllowed":false}
{"v":1,"id":"NEW_HOST_UUID","ok":true,"result":{"keyid":"sha256:SPKI_DIGEST","signature":"PADDED_BASE64_RAW_64_BYTES"}}
```

On failure return `{"v":1,"id":"REQUEST_UUID","ok":false,"error":{"code":"DENIED"}}`.
Do not add messages, stacks or retry hints. The allowed codes are:

| Code | Meaning |
| --- | --- |
| CANCELLED | Operation cancelled |
| INTERACTION_REQUIRED | Unattended operation unavailable |
| PIN_INVALID | PIN rejected |
| PIN_LOCKED | PIN locked |
| DEVICE_MISSING | Device unavailable |
| DENIED | Access denied |
| TIMEOUT | Deadline exceeded |
| UNAVAILABLE | Service unavailable |
| KEY_MISMATCH | Pinned key unavailable |
| MESSAGE_TOO_LARGE | Input exceeds cap |
| UNSUPPORTED_ALGORITHM | Pure Ed25519 unsupported |
| INVALID_REQUEST | Invalid request |
| INTERNAL | Internal helper failure |

Cancellation is best effort:
`{"v":1,"id":"CANCEL_UUID","op":"cancel","requestId":"SIGN_UUID"}`.
Acknowledge with `{"v":1,"id":"CANCEL_UUID","ok":true,"result":{"cancelled":true}}`.
Late signatures are discarded. Stay in the host-created process group; do not
daemonize or call setsid. AIWG waits 250 ms, sends group TERM, then group KILL
750 ms later, and bounds cleanup to two seconds. Orderly host exit and SIGTERM/SIGINT/SIGHUP/SIGQUIT kill tracked groups.

Limits: raw PAE 1,024 bytes or the registered lower cap; request line 16 KiB;
describe line 4 KiB; any response and total stdout 64 KiB; discarded stderr
16 KiB; JSON depth eight. Protocol integers use canonical decimal notation without
fractions, exponents or leading zeros. Caps apply before buffering a newline. Describe has
five seconds, unattended signing ten seconds, and the lifecycle twenty seconds,
all shortened by the operation deadline. Registered routine operations allow
eight seconds including cleanup. Each audit record starts a new process.

An operator registers the helper through the existing reviewed host-registry
plan, never project configuration. Add a `tools` entry with an absolute native executable, digest, owner/mode and the complete dependency
path/digest closure. The executable must be a native ELF binary; shebang scripts and any other
non-native file are refused, because the system would run them under an unpinned
shell. Register the native interpreter as the executable, pass the script in fixed args, and pin the script
and its dependencies in the closure. The `plugin` provider specifies `id`, `toolRef`, fixed nonsecret `args`
(up to 32), `protocol: "aiwg-signer.v1"`, `publicSpkiDer`, `interaction: "none"`,
`maxMessageBytes`, `escrowLocations` and a content-addressed `qualification` ref.
Use the account's existing `security/qualification` evidence store. Registration
alone does not qualify a provider: readiness refuses missing or stale evidence.
The closed `processQualification` schema in HostKeyRegistry.v1 defines that record.
The qualification record binds the provider configuration, registry resources,
Node/kernel versions, protocol, measured audit-pair budget and passed outcomes
(`exact-bytes`, `strict-wire`, `process-tree-cleanup`, `secret-isolation`,
`tool-closure`, `audit-pair-budget`). Qualification requires actual operator checks.

AIWG pins a trusted cwd of `/`, builds the environment from only passwd HOME
and `LC_ALL=C`, and verifies executable/dependency ownership, nonwritability,
symlinks and hashes before spawn and dispatch. A root-owned sticky traversal
ancestor such as `/tmp` is allowed only above the protected installation directory.
Describe must match the registered Ed25519 SPKI, key id and interaction; it can
only lower the message cap. AIWG rejects ambiguous JSON, duplicate or prototype
keys, bad UTF-8/base64, unknown fields, mismatched UUIDs and unexpected output.
It verifies every signature locally before publication and requires EOF plus
exit zero. No raw helper diagnostics reach users. Protected registry checks run
before and after signing. Path-spawn hashes do not remove same-UID replacement
races, and process groups do not sandbox a deliberately malicious trusted helper.
macOS process signers refuse; Windows retains its signing-unsupported message.

The test-only transit wrapper imports AIWG's built-in transit adapter. Production
plugins have no AIWG credential channel or nested transit-auth configuration.
