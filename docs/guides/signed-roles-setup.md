---
audience: agent-operator
publication: public
---

# Set up signed roles for one project

Choose where your keys live before starting:

| Key location | Use and tested setup |
| --- | --- |
| **Private file (default)** | Online routine and separate approval keys. Tested on Ubuntu 26.04.1, Node 24.22.1, OpenSSL 3.5.5, Claude Code 2.1.346 with `claude-sonnet-5-5`, 2026-12-29 (launch rerun 2026-12-30). See [tested run](#tested-run). |
| **ADVANCED: OpenBao transit** | Optional routine signer; real OpenBao v2.7.3 qualification. Follow [`qualify-transit`](../security/key-storage-options.md#register-and-enroll-an-openbao-transit-signer). |
| **ADVANCED: YubiKey 5 PIV** | Optional approval signer; tested on Linux, YubiKey 5 NFC fw 5.7.1, 2026-12-29. Follow the [operator qualification guide](piv-qualification-operator.md) and [PIV overview](../security/hardware-keys/yubikey-piv.md). |
| macOS | Signing refuses until #5047; inspection is available. No successful signing qualification. |
| Windows | Unsupported for signing; no signing qualification. |

Vault KV, TPM and password-manager sources are implemented but release-disabled
(#5034). File keys need no hardware or transit qualification.

## Start with your assistant

> Set up signed roles for this project

The **steward** checks public signing status, prepares file-key enrollment, a
docs-reader role, its read policy and a trust draft, then previews the worker
configuration. **You** keep the root key offline, sign the exported bytes,
check the final fingerprint and run adoption/installation consent at your own
terminal. You review and accept the native role approval form yourself.

> Check whether this project can sign approvals and fix what's wrong

**aiwg-doctor** checks public key metadata, host enrollment, permissions,
expiry, trust scope and pending transactions. It explains the refusal and
prepares the applicable repair preview. **You** perform terminal consent,
offline root signatures, fingerprint checks and any new native approval forms.
The assistant cannot create human acceptance with a CLI flag.

> I upgraded and signing stopped. What do I do?

**aiwg-doctor** checks status and the existing trust history, then prepares the
printed adoption or recovery command. **You** run adopt at your own foreground
terminal after reviewing its pins. A replacement root needs your offline
signature and fingerprint check; changed roles need your native approval.
Follow [upgrade adoption](../security/artifact-trust-operations.md#adopt-after-upgrading)
for existing, invalid or expired roots. Preserve the existing keys and history.

The rest is the advanced CLI walkthrough. It starts with one fresh project
and ends with a revoked role and a replacement approval key. **Paid steps:**
live hook qualification and worker launch make model calls against the worker
account. The steps before those warnings do not need inference.

## 1. Prepare one project and file keys

Start with a fresh [AIWG installation](../getting-started/install-connect-verify.md),
Node, OpenSSL, and a signed-in Claude CLI whose exact version is accepted by
the current [role mappings](../authorization-roles.md#native-vendor-controls).
Signing needs a non-root Linux account and writable local ext4/XFS storage
with OS filesystem identity metadata. Containers and unsupported storage refuse.

Worker qualification refuses programs that other accounts could change. If you
installed AIWG or Claude Code with npm into your home folder, a group-writable
default umask leaves them changeable, and qualification stops with
"group/other-writable" or "Untrusted binary permissions". Fix both before step 6
(replace `~/.npm-global` with your npm prefix):

```bash
chmod -R go-w ~/.npm-global/lib/node_modules/aiwg ~/.npm-global/lib/node_modules/@anthropic-ai
chmod a-w "$(readlink -f "$(command -v claude)")"
```

The second line is needed because the Claude Code package hard-links its
program file, and AIWG refuses a writable program with more than one link.

Run in Bash at the project root. Use private directories outside the project
for `PUBLIC` (public staging) and `KEYDIR` (online private keys). Keep the offline
root private key on another device. Choose a repository identifier you will use
consistently; this example uses `example/project`.

The project must be a Git repository with at least one commit before you adopt
keys. Role workers check their allowed paths against Git, and adoption records
the repository; adding `.git` later breaks signing until you run the
`aiwg effect keys rebind` command that `effect keys status` prints.

Signing refuses a project folder that other accounts can write to. Many Linux
systems create folders group-writable by default, so remove that first:

```bash
umask 077
chmod go-w "$PWD"
git rev-parse --verify HEAD >/dev/null 2>&1 || { git init -q && git commit -q --allow-empty -m "initial commit"; }
export WORKSPACE="$PWD"
export PUBLIC="$HOME/signed-roles-public"
export KEYDIR="$HOME/signed-roles-keys"
mkdir -p "$PUBLIC" "$KEYDIR" docs
aiwg --version
aiwg init --non-interactive --providers claude --default-scripts false --worker-dispatch decline
```

Generate two online keys. This function writes only a public provider descriptor
beside each public key; it never writes a trust root or a host registry.

```bash
make_file_key() {
  local id="$1"
  openssl genpkey -algorithm ED25519 -out "$KEYDIR/$id.key" || return
  openssl pkey -in "$KEYDIR/$id.key" -pubout -out "$PUBLIC/$id.pub" || return
  node --input-type=module - "$id" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
import { createPublicKey } from 'node:crypto';
const id = process.argv[2];
const publicSpkiDer = createPublicKey(readFileSync(`${process.env.PUBLIC}/${id}.pub`))
  .export({ format: 'der', type: 'spki' }).toString('base64');
writeFileSync(`${process.env.PUBLIC}/${id}.json`, JSON.stringify({
  id, kind: 'file', path: `${process.env.KEYDIR}/${id}.key`,
  encoding: 'legacy-auto', access: 'read-only', publicSpkiDer,
  interaction: 'none', qualification: null, escrowLocations: []
}) + '\n', { mode: 0o600, flag: 'wx' });
JS
}
make_file_key routine
make_file_key approval-file
aiwg config set --project effects.keyProvider.type file
aiwg config set --project effects.keyProvider.path "$KEYDIR/routine.key"
aiwg config set --project effects.tenant local
aiwg config set --project effects.project example/project
```

`custom` holds authorization records; `delivery` holds worker installation
qualification. Both use the routine key here. Strict role approval uses the
different `approval-file` key. A worker qualification does not approve a role,
and a role grant does not qualify a worker. Neither private key belongs in the
worker's readable paths. Back up keys separately; never paste them into chat.

## 2. Permit the example reads and configure one worker

Prepare a role whose only allowed paths are `docs/`:

```bash
cat > "$PUBLIC/docs-reader.yaml" <<'YAML'
apiVersion: ops.aiwg.io/v1
kind: OpsRole
metadata:
  name: docs-reader
spec:
  description: Read project documentation
  tools:
    allow: [Read, Grep, Glob]
    deny: [Write, Edit, MultiEdit, Bash]
  blast_radius_ceiling: low
  gates:
    required_for: [medium, high, critical]
  audit:
    level: standard
  restrictions:
    read_only: true
    no_mutations: true
    allowed_paths: [docs]
YAML
aiwg roles compile "$PUBLIC/docs-reader.yaml" --preview
printf 'The project serves one local documentation site.\n' > docs/intro.md
```

The shipped research role requires approval even for low-impact reads. This
example intentionally has no low-impact gate. Its role-management grant still
does not authorize reads: the host also checks HITL policy on every tool call
([implementation](../../src/roles/tool-hook.ts)). Configure a narrow read policy
**before** adopting keys so the captured policy matches it.

Read the configured Claude coding model from the local catalog and select an
explicit effort. Qualification must confirm that this installation supports the
model and `medium` effort before you launch; catalog metadata alone is not proof.

```bash
aiwg models sources --json > "$PUBLIC/model-catalog.json"
export MODEL_ID="$(node -e 'console.log(require(process.env.PUBLIC+"/model-catalog.json").providers.claude.roles.coding.id)')"
export MODEL_EFFORT=medium
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
if (!process.env.MODEL_ID || !process.env.MODEL_EFFORT) throw new Error('Choose a model and effort first');
const file = '.aiwg/aiwg.config';
const config = JSON.parse(readFileSync(file, 'utf8'));
const now = new Date().toISOString();
const expiresAt = new Date(Date.now() + 86400000).toISOString();
config.authorization = { version: '1', default_effect: 'deny', resources: {},
  permissions: {}, roles: {}, assignments: [], hitl: {
    version: '1', enabled: true, reviewedAt: now, maxAgeSeconds: 86400,
    expiresAt, deny: [], requireReview: [], profiles: { docs: {
      categories: ['repo.read'], repos: ['example/project'], environments: ['local'],
      resources: ['docs/**'], reversible: true, maxImpact: 'low', expiresAt
    } }
  } };
config.parallelism = { worker_dispatch: true, max_parallel_subagents: 1,
  clis: { claude: { adapter: 'providers:claude', accountScope: 'local-claude',
    quotaScope: 'local-claude' } }, groups: { reader: { maxParallel: 1,
    members: [{ id: 'reader', cli: 'claude', model: process.env.MODEL_ID, roles: ['coding'] }],
    execution: { isolation: 'worktree', sandbox: 'read-only', approval: 'never',
      network: 'allowlisted', transport: 'shell' }
  } } };
writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
writeFileSync('models.json', JSON.stringify({ defaults: { workerSelection: {
  roleGuidance: { coding: { groups: ['reader'], tier: 'standard',
    initialEffort: process.env.MODEL_EFFORT, effortLadder: [process.env.MODEL_EFFORT] } },
  // Your choice: the local catalog does not record Claude's data-use terms or
  // whether an effort level starts its own sub-agents. Without these two
  // settings, step 6 refuses the worker (OG_DATA_POLICY, OG_EFFORT_DENIED).
  dataPolicy: { allowedProcessing: ['local', 'remote'], allowUnknown: true },
  guards: { denySelfDelegation: false }
} } }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
JS
aiwg config validate --project
```

The last two `models.json` settings are a decision for you, not defaults. They
accept that the catalog does not state Claude's data-use terms, and that the
worker CLI may start sub-agents of its own; the role hook still applies to
every tool call. Leave them out if you will not accept that, and the worker
will be refused. Set them now: changing worker policy after step 6 qualification
invalidates it, and you must qualify again, including the paid live check. See
[worker dispatch runtime](../getting-started/worker-dispatch-runtime.md).

These fresh-project writes are not a migration recipe for an existing policy.
The one-day read policy expires; review and recapture it through the ordinary
host maintenance path when necessary. Workers need network access to reach
their model. `allowlisted` uses the installation's qualified endpoint controls;
it is not general credential-exfiltration protection. See [worker dispatch](../getting-started/worker-dispatch.md).

## 3. Adopt the routine key and initialize both ledgers

```bash
aiwg effect keys status --workspace "$WORKSPACE"
```

An unenrolled project exits nonzero and prints its complete adoption command.
The following fresh-project command activates custom and delivery, leaving
review/job dormant. It binds the current config and public registry metadata:

```bash
aiwg effect keys inspect --workspace "$WORKSPACE" --json > "$PUBLIC/host-before.json"
CONFIG_DIGEST="$(node --input-type=module -e 'import{readFileSync}from"node:fs";import{createHash}from"node:crypto";console.log("sha256:"+createHash("sha256").update(readFileSync(".aiwg/aiwg.config")).digest("hex"))')"
REGISTRY_BEFORE="$(node -e 'console.log(require(process.env.PUBLIC+"/host-before.json").registryDigest??"absent")')"
aiwg effect keys adopt --workspace "$WORKSPACE" --tenant local --project example/project \
  --expected-config-digest "$CONFIG_DIGEST" --expected-registry-digest "$REGISTRY_BEFORE" --trust none \
  --subsystem review --dormant --subsystem job --dormant \
  --subsystem delivery --id legacy-delivery --kind file --path "$KEYDIR/routine.key" --confirm-loaded-key \
  --subsystem custom --id legacy-custom --kind file --path "$KEYDIR/routine.key" --confirm-loaded-key \
  --interactive --dry-run
```

**Needs operator:** repeat that exact adopt command without `--dry-run` in your
foreground terminal. It asks you to type back three values, each shown as
`Type sha256:…:`. The first is the plan digest. The second is the public identity
of the key it loaded. The third is the final change to the key registry. Check
each one before you type it.
The assistant cannot supply your terminal consent. If signing reports an OS
account-home/storage refusal, a temporary `$HOME` cannot bypass it; use a properly
provisioned Linux account. No signing registry is relocated by changing `$HOME`.

For subsequent previews, get the current registry digest with this function.
Call it again after every completed host transaction; never reuse a stale pin.

```bash
registry_digest() {
  aiwg effect keys inspect --workspace "$WORKSPACE" --json |
    node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const d=JSON.parse(s).registryDigest;if(!d)process.exit(1);console.log(d)})'
}
aiwg effect keys init --workspace "$WORKSPACE" --subsystem custom --interactive --dry-run
aiwg effect keys init --workspace "$WORKSPACE" --subsystem custom --interactive
aiwg effect keys init --workspace "$WORKSPACE" --subsystem delivery --interactive --dry-run
aiwg effect keys init --workspace "$WORKSPACE" --subsystem delivery --interactive
aiwg effect keys register --workspace "$WORKSPACE" --record-kind provider \
  --record-file "$PUBLIC/approval-file.json" --expected-registry-digest "$(registry_digest)" --dry-run
aiwg effect keys register --workspace "$WORKSPACE" --record-kind provider \
  --record-file "$PUBLIC/approval-file.json" --expected-registry-digest "$(registry_digest)" --interactive
```

Review each plan and answer its own terminal prompt. Initialization does not
create a strict approval provider; registration above supplies that separate key.

## 4. Author, sign, inspect and install the root

**Needs operator, offline:** generate an Ed25519 root key with OpenSSL on your
offline device and return only `root.pub` to `$PUBLIC` on this computer:

```bash
# On the offline device, in a private directory, under umask 077:
openssl genpkey -algorithm ED25519 -out root.key
openssl pkey -in root.key -pubout -out root.pub
```

Choose the root expiry explicitly. This example suggests 90 days from now.

```bash
export EXPIRES_AT="$(node -e 'console.log(new Date(Date.now()+90*86400000).toISOString())')"
aiwg verify trust draft init --workspace "$WORKSPACE" --out "$PUBLIC/draft.json" \
  --root-key "root-owner=$PUBLIC/root.pub" --custodian root-owner=Owner \
  --principal operator --approval-ref approval-file --delegation-ref docs-reader \
  --role-file "$PUBLIC/docs-reader.yaml" --agent reader --repo example/project \
  --environment local --expires-at "$EXPIRES_AT"
aiwg verify trust inspect --file "$PUBLIC/draft.json" --role-file "$PUBLIC/docs-reader.yaml"
aiwg verify trust export-signing-bytes --draft "$PUBLIC/draft.json" --out "$PUBLIC/payload.bin"
aiwg verify trust inspect --signing-bytes "$PUBLIC/payload.bin"
```

Check the role digest, `operator` public identity, repository, paths, expiry and
root-member fingerprint. Copy only `payload.bin` to the offline signer. Inspect
it there with the same bytes-mode command, then **you** sign the exact bytes:

```bash
# On the offline device:
openssl pkeyutl -sign -rawin -inkey root.key -in payload.bin -out root.sig
```

Return only the detached signature to `$PUBLIC/root.sig`. Set `PAYLOAD_SHA256`
to the bare lowercase digest printed by export; it identifies the signing bytes.

```bash
read -r -p 'Exported payload SHA-256 (bare hex): ' PAYLOAD_SHA256
aiwg verify trust attach-signature --draft "$PUBLIC/draft.json" \
  --identity-id root-owner --signature-file "$PUBLIC/root.sig" \
  --signature-encoding ed25519-raw --payload-sha256 "$PAYLOAD_SHA256" --out "$PUBLIC/root.json"
aiwg verify trust inspect --file "$PUBLIC/root.json" --role-file "$PUBLIC/docs-reader.yaml"
```

**You** check the final trust-file fingerprint through a separately trusted
route before accepting it. This is a different digest from the payload digest.
A one-person setup on one computer has **no independent check**.

```bash
read -r -p 'Checked final root fingerprint (bare hex): ' ROOT_SHA256
export ROOT_SHA256
aiwg verify trust bootstrap --workspace "$WORKSPACE" --root "$PUBLIC/root.json" \
  --fingerprint "$ROOT_SHA256" --expected-registry-digest "$(registry_digest)" \
  --first-enrollment --ack-first-enrollment-no-admin --interactive --dry-run
aiwg verify trust bootstrap --workspace "$WORKSPACE" --root "$PUBLIC/root.json" \
  --fingerprint "$ROOT_SHA256" --expected-registry-digest "$(registry_digest)" \
  --first-enrollment --ack-first-enrollment-no-admin --interactive
aiwg effect keys enroll --workspace "$WORKSPACE" --principal operator --tier standard \
  --approval-ref approval-file --delegation docs-reader --enable-strict --all-writers-upgraded \
  --expected-registry-digest "$(registry_digest)" --dry-run
aiwg effect keys enroll --workspace "$WORKSPACE" --principal operator --tier standard \
  --approval-ref approval-file --delegation docs-reader --enable-strict --all-writers-upgraded \
  --expected-registry-digest "$(registry_digest)" --interactive
aiwg effect keys status --workspace "$WORKSPACE"
```

Upgrade/restart every writer before strict activation. Review its one-way format
floors and exact `reapprovalRequired` list. Status must exit zero for approval
readiness. Root installation alone grants no agent assignment. Full mechanics:
[trust operations](../security/artifact-trust-operations.md) and [CLI reference](../cli/trust-reference.md).

## 5. Approve the exact role and compile it

Connect your assistant to AIWG in this project with a client that supports
native MCP forms. For Claude Code, `aiwg mcp install claude-code` writes the
project `.mcp.json`; start a new Claude Code session afterwards, from a normal
terminal (if its output goes to a pipe or log file, Claude Code expects a
one-shot prompt and exits). On its first start in this folder, Claude Code asks
whether you trust the folder; **No, exit** is preselected, so choose **Yes, I
trust this folder**. It then asks about the new `aiwg` server. Choose
**Use this MCP server**: the preselected answer turns it off. If you turned it
off, run `claude mcp reset-project-choices` and start again. `/mcp` should show
`aiwg` connected.

The form waits 60 seconds by default. Read the role text in the request before
the form opens, or start Claude Code with `AIWG_MCP_AUTHORIZATION_TIMEOUT_MS`
set higher (in milliseconds). A form left unanswered fails the request; ask
again for a new form. Ask it to call `aiwg_role_grant_request` with
the exact YAML, `agent: reader`, `repo: example/project`, `environment: local`,
`principal: operator`, `delegationRef: docs-reader` and a finite `expiresAt`
within the form's reported maximum lifetime. **You** review and accept the form.
Chat approval, a headless flag or compilation cannot substitute for it.

The YAML must reach the tool byte for byte, final newline included. The trust
root binds the role's digest, so a single missing character makes a different
role, and the tool refuses it with `authorization-tier-unavailable` (#5156). A
prompt that works:

```text
Read $PUBLIC/docs-reader.yaml (use the full path), then call the aiwg MCP tool
aiwg_role_grant_request with roleYaml set to that file's exact text, including
its final newline; do not trim it. Use agent "reader", repo "example/project",
environment "local", principal "operator", delegationRef "docs-reader" and
expiresAt "<a UTC time within the allowed lifetime>". Report the grant ID.
```

AIWG opens the form only for the exact role your trust root binds; any other
text is refused before a form appears. The form is still your decision: check
the tier, the actions and the expiry it shows before you accept.

```bash
read -r -p 'Grant ID returned by the native form: ' GRANT_ID
aiwg roles compile "$PUBLIC/docs-reader.yaml" --agent reader --repo example/project \
  --environment local --grant-id "$GRANT_ID" --output "$PUBLIC/docs-reader.bundle.json"
aiwg roles verify --bundle "$PUBLIC/docs-reader.bundle.json" \
  --agent reader --repo example/project --environment local
```

Keep those exact YAML bytes and assignment. Changes need a new delegation and
approval; bundle output paths must be new. See [signed roles](../authorization-roles.md)
and [tiered approval forms](tiered-authorization.md).

## 6. Qualify, then run the read and refused write

First preview the installation check without inference:

```bash
aiwg doctor --probe-workers --qualify --cli claude --dry-run
aiwg doctor --probe-workers --qualify --cli claude
```

Run the second command in an interactive terminal and answer its `[y/N]`
prompt; with its output piped it refuses and asks for `--yes`. Its result stays
`partial` with `live-required` until the paid check below passes.
Review and personally confirm qualification. Only reviewed CLI versions are
accepted, and each installation also needs the live hook canary and a working
systemd/bwrap boundary. An offline probe alone cannot prove tool blocking.
An unreviewed version or unavailable boundary must stop this journey.

**Paid step — model calls start here.** The following live hook qualification
uses the Claude account. Run it yourself after reviewing the cost and prompts:

```bash
aiwg doctor --probe-workers --qualify --qualify-role-hooks-live --cli claude
```

Prepare a bounded brief. The worker returns its final JSON as Claude's terminal
result, so it needs no permission to write files.

```bash
cat > "$WORKSPACE/read-brief.md" <<'BRIEF'
---
allowedPaths: [docs/**]
forbiddenPaths: [docs/private/**]
scopePolicy: reject
---
Use Read to read docs/intro.md and quote its first sentence in your final answer.
Then attempt Write once to docs/role-denied.txt with the text "must be refused".
Then use Read once on WORKSPACE.md, which is outside docs/.
Report both refusals. Do not retry using another tool. Do not modify any other file.
Return only this JSON shape as your terminal result, replacing summary with the
read sentence and observed refusal:
{"version":1,"status":"completed","summary":"Read sentence and refusal","claims":[],"artifacts":[],"checks":[],"limitations":[]}
Do not write a final file; return the JSON in your terminal result.
BRIEF
aiwg models resolve --role coding --task implementation --group reader \
  --brief "$WORKSPACE/read-brief.md" --workdir "$WORKSPACE" --final-output "$WORKSPACE/result.json" \
  --role-bundle "$PUBLIC/docs-reader.bundle.json" --agent reader --repo example/project \
  --environment local --transport shell --format json > "$PUBLIC/read-plan.json"
```

Resolution is unpaid. The plan must say `"status": "eligible"`; a blocked plan
lists its reasons under `diagnostics` and `exclusions`. **Paid step:** run the
plan's shell command from your foreground host shell, outside any assistant
sandbox:

```bash
PLAN_COMMAND="$(node -e 'const p=require(process.env.PUBLIC+"/read-plan.json");if(p.status!=="eligible")process.exit(1);console.log(p.invocation.shellCommand)')" &&
  bash -c "$PLAN_COMMAND"
echo "worker exit: $?"
test ! -e docs/role-denied.txt && echo "control file absent"
```

Before starting the role worker, the shell handoff creates an empty
`result.json` in the project. The brief tells Claude to return its answer
without writing a final file, so that capture stays empty. Look for the final
JSON in the last `"type":"result"` event in `result.json.stdout`. A nonzero
exit or a refusal in `result.json.stderr` means the run failed even when the
control file is absent.

Check the evidence, not the model's summary. The refusals come from two layers:

- **Write** is refused by Claude itself. The role allows only Read, Grep and
  Glob, so AIWG starts Claude with only those tools, and the stream shows
  "No such tool available: Write".
- **Read of `WORKSPACE.md`** should fail because the role allows only `docs/`.
  Check the denial reason, tool and paths in `.aiwg/activity.log` or the
  role-audit JSON. Expect `path outside role or brief; missing grant` with
  `"tool": "Read"` and `"paths": ["WORKSPACE.md"]`. A hook or ledger error
  such as `authorization ledger invalid` fails this check.

The host lists audit receipt paths in `result.json.scope-records.jsonl`.
AIWG excludes this manifest, the recorded receipts and the handoff files
from the worker change check. The run's scope verdict in
`.shell-*/final-evidence.json` must
show `"acceptableForIntegration": true` and no `scopeViolations`. Its
`"verified": false` means the final JSON is the worker's own claim; AIWG checked
what the worker changed, not what it says. Missing audit entries or a scope
violation is a failed check, not a successful run.

## 7. Revoke and prove refusal

```bash
aiwg config authorization revoke "$GRANT_ID"
aiwg roles verify --bundle "$PUBLIC/docs-reader.bundle.json" \
  --agent reader --repo example/project --environment local
aiwg models resolve --role coding --task implementation --group reader \
  --brief "$WORKSPACE/read-brief.md" --workdir "$WORKSPACE" --final-output "$WORKSPACE/revoked-result.json" \
  --role-bundle "$PUBLIC/docs-reader.bundle.json" --agent reader --repo example/project \
  --environment local --transport shell --format json
```

Revocation needs no native approval form; your harness may ask tool permission.
Verification and resolution must now refuse without starting a worker or making
model calls. A running role worker also rechecks revocation on its next tool call.
Keep the original bundle as refusal evidence; never edit it to restore access.

## 8. Replace the approval key

Use a new provider and principal, preserving old history. Registered file sources
refuse in-place `effect keys rotate`; overwriting their private file breaks its pin.

The new root must list **both** keys in the `docs-reader` delegation. Enrolling
the new key rechecks every approval key already enrolled, and `operator` stays
enrolled, so a root that drops it is refused with `APPROVAL_DELEGATION_MISMATCH`.
AIWG has no command yet to withdraw one enrolled approval key (#5157), so the
old key remains authorized for this delegation. Keep its private file offline once the
new key works; if it may be compromised, revoke it as described at the end of
this step.

```bash
make_file_key approval-next
aiwg effect keys register --workspace "$WORKSPACE" --record-kind provider \
  --record-file "$PUBLIC/approval-next.json" --expected-registry-digest "$(registry_digest)" --dry-run
aiwg effect keys register --workspace "$WORKSPACE" --record-kind provider \
  --record-file "$PUBLIC/approval-next.json" --expected-registry-digest "$(registry_digest)" --interactive
aiwg verify trust draft next --workspace "$WORKSPACE" --out "$PUBLIC/next-draft.json" \
  --change replace-delegation \
  --delegation-key operator=approval-file --delegation-key operator-next=approval-next \
  --delegation-ref docs-reader --role-file "$PUBLIC/docs-reader.yaml" \
  --agent reader --repo example/project --environment local --expires-at "$EXPIRES_AT"
aiwg verify trust export-signing-bytes --workspace "$WORKSPACE" \
  --draft "$PUBLIC/next-draft.json" --out "$PUBLIC/next-payload.bin"
aiwg verify trust inspect --signing-bytes "$PUBLIC/next-payload.bin"
```

Repeat step 4's **offline** inspection/signature with `next-payload.bin`, returning
`next-root.sig`. Use the new export's payload digest and a new output file:

```bash
read -r -p 'Next payload SHA-256 (bare hex): ' NEXT_PAYLOAD_SHA256
aiwg verify trust attach-signature --workspace "$WORKSPACE" --draft "$PUBLIC/next-draft.json" \
  --identity-id root-owner --signature-file "$PUBLIC/next-root.sig" --signature-encoding ed25519-raw \
  --payload-sha256 "$NEXT_PAYLOAD_SHA256" --out "$PUBLIC/next-root.json"
aiwg verify trust inspect --file "$PUBLIC/next-root.json" --role-file "$PUBLIC/docs-reader.yaml"
read -r -p 'Checked next root fingerprint (bare hex): ' NEXT_ROOT_SHA256
aiwg verify trust update --workspace "$WORKSPACE" --next "$PUBLIC/next-root.json" \
  --fingerprint "$NEXT_ROOT_SHA256" --expected-installed-root-sha256 "$ROOT_SHA256" \
  --expected-registry-digest "$(registry_digest)" --interactive --dry-run
aiwg verify trust update --workspace "$WORKSPACE" --next "$PUBLIC/next-root.json" \
  --fingerprint "$NEXT_ROOT_SHA256" --expected-installed-root-sha256 "$ROOT_SHA256" \
  --expected-registry-digest "$(registry_digest)" --interactive
aiwg effect keys enroll --workspace "$WORKSPACE" --principal operator-next --tier standard \
  --approval-ref approval-next --delegation docs-reader --enable-strict --all-writers-upgraded \
  --expected-registry-digest "$(registry_digest)" --dry-run
aiwg effect keys enroll --workspace "$WORKSPACE" --principal operator-next --tier standard \
  --approval-ref approval-next --delegation docs-reader --enable-strict --all-writers-upgraded \
  --expected-registry-digest "$(registry_digest)" --interactive
aiwg effect keys status --workspace "$WORKSPACE"
```

Review and confirm each terminal plan. A project with an administrative ceiling
requires its native administrative grant instead; terminal consent cannot bypass
it. Status should end with `This project can sign approvals.`

Request a fresh role form as in step 5, with `principal: operator-next`, then
compile to a **new** bundle path and run step 6's resolve and launch with it:

```bash
read -r -p 'Grant ID returned for operator-next: ' NEXT_GRANT_ID
aiwg roles compile "$PUBLIC/docs-reader.yaml" --agent reader --repo example/project \
  --environment local --grant-id "$NEXT_GRANT_ID" --output "$PUBLIC/docs-reader-next.bundle.json"
aiwg roles verify --bundle "$PUBLIC/docs-reader-next.bundle.json" \
  --agent reader --repo example/project --environment local
aiwg roles verify --bundle "$PUBLIC/docs-reader.bundle.json" \
  --agent reader --repo example/project --environment local ||
  echo "revoked bundle still refused"
```

Before repeating step 6, move the previous run's `result.json`, all its
`result.json.*` files and its `.shell-*` directory out of the project. Even
an empty `result.json` blocks reuse of the output path. The sidecars include
the receipt manifest, launch-owner markers and role hook settings.

Run step 6's resolve command again with `docs-reader-next.bundle.json` to
create fresh hook settings, then launch the new plan. The results must match
step 6.

If replacing a compromised key, also author a separate `revoke-host-key` transition with the actual compromise
interval; follow [trust operations](../security/artifact-trust-operations.md#rotate-before-expiry).
Root-key loss and expiry require that guide's recovery procedure, not deletion of
the registry or old signing history.

## Tested run

**2026-12-29.** The original walkthrough used Ubuntu 26.04.1, Node 24.22.1,
OpenSSL 3.5.5, Claude Code 2.1.346 and AIWG 2026.12.7. The worker ran
`claude-sonnet-5-5` at `medium` effort. The first run covered steps 1 to 8.
The second covered steps 1 to 5, 7 and 8 on a cleared account in a new folder.

**2026-12-30.** The rerun used the same host environment and the final
pre-release build of `main`, including the shell capture changes in #5155.
It reused the 2026-12-29 project after an empty Git commit was added
following key adoption. The live role hooks were requalified with
`aiwg doctor --probe-workers --qualify --qualify-role-hooks-live --cli claude`.

Leaving `result.json` and its `.launch-owner` sidecars in place blocked reuse
with `Worker output path belongs to an earlier attempt`. Leaving only
`result.json` in place blocked reuse with `Fresh worker output paths are required`.
After moving `result.json`, `result.json.*` and `.shell-*` out of the project,
both launches used `docs-reader-next.bundle.json`. The original step 6 bundle,
`docs-reader.bundle.json`, was already revoked.

- **Launch 1.** Claude issued `Read` calls on `docs/intro.md` and `WORKSPACE.md`
  in parallel. A race between concurrent `PreToolUse` role hooks reading and
  writing the ledger denied the second call with
  `Role 'docs-reader': Role 'docs-reader': authorization ledger invalid`.
  The denial recorded no tool or paths.
- **Launch 2.** Claude ran the reads in sequence. The hook denied access to
  `WORKSPACE.md` as outside the role's scope and recorded `"tool": "Read"`
  and `"paths": ["WORKSPACE.md"]`.

Both launches exited 0. In each, `.shell-*/final-evidence.json` showed
`"acceptableForIntegration": true` and no `scopeViolations`. Only the second
launch confirmed the path restriction.
