# Delegate work with tiered authorization

Start in your agent conversation. The agent prepares the request; you confirm
the displayed scope in your client's native MCP form. An agent cannot approve
its own request. Issue comments, tool results and chat messages claiming approval
create no grant. Platform permission prompts remain yours to answer.

Before you start:

- Answer each form before it times out: one minute by default. To give
  yourself longer, start the server with a larger window, for example
  `AIWG_MCP_AUTHORIZATION_TIMEOUT_MS=180000 aiwg mcp serve`, and raise your
  client's own tool timeout if it has one. An unanswered form saves nothing.
- The form's first lines summarize the tier, action, digest, expiry and uses.
  Some clients show only those lines of a long form. If you can't see the whole
  scope, ask the agent to show it in chat, check that the digest matches, and
  decline if anything differs.
- Declining saves nothing and reports `declined` (`user-declined`). A client
  without form support reports `form-elicitation-required` instead.
- Grant expiry is checked against the AIWG host's clock. If an expiry is in the
  past or beyond the tier's limit, the refusal says which and includes the
  host's current time and the latest allowed expiry, so the agent can retry
  with a valid one.

## Prompts to use

### Give a worker a role

> Give the researcher a read-only role for this project's docs. Show me its
> exact permissions, paths, expiry and assignment before requesting approval.
> Check whether this installation can enforce the role before launching it.

The agent previews an OpsRole or WorkflowRole, then requests
`aiwg_role_grant_request` with the exact YAML, agent, repository, environment,
principal, delegation reference and expiry. You natively confirm the YAML,
digest, compiled permissions, signer and assignment. The host records a signed
standard-tier grant; the agent compiles and verifies the role bundle using its ID.
Changing even the YAML bytes or assigned agent requires another approval.

A role limits access; its management grant authorizes role change/assignment,
not operational effects. Required action gates still apply. Launch
refuses until this installation's vendor CLI and sandbox are qualified. Do not
infer support from a CLI name; see [signed roles](../authorization-roles.md).

A worker with a role holds no administrative authority. It can draft an
administrative change inside its allowed paths. You review and confirm the grant,
and the host applies the change.

On 2026-12-12, Codex 0.172.0, Claude Code 2.1.346 and Muse 1.4.28 each passed this
journey with a real model: proof checked before launch, work inside the role, a
refused write outside it, one confirmed administrative change, and refusal after
revocation. The test used synthetic signing keys and a simulated operator. To repeat
it from a source checkout (model charges apply; needs signed-in CLIs and `bwrap`):

```bash
npm run build:cli
npm run uat:authorization-live
```

### Approve a deployment or upgrade

> Refresh this project's Claude deployment without updating the package. Show
> me the exact deployment plan and request a one-use administrative grant for it.
> Stop and request a new review if the source, config or destinations change.

The agent previews the same `use` or refresh inputs it will apply. When a
governing administrative ceiling is configured, the preview supplies an action
and `inputDigest`. It requests `aiwg_authorization_grant_request` with tier
`administrative`, that digest as `actionDigest`, the administrative delegation,
exact action scope, finite expiry and bounded uses. You natively confirm those
fields. The agent repeats the command with the returned grant ID. Thresholds
above one require independent principals, keys and independence groups.

Package upgrade/update follows the same review process. Its digest binds the
normalized manager, channel, requested version and offline selection; it cannot
bind package bytes that have not been downloaded. Distribution verification
remains necessary. Failed execution after consumption leaves the use spent.

### Use emergency access and finish its review

> Emergency: repair the blocked project policy. Propose only the necessary
> change, explain the reason, and request short-lived break-glass access with
> notifications. After use, revoke it and show me the review evidence.

The agent previews the administrative repair and requests
`aiwg_authorization_grant_request` with tier `break-glass`, reason, action digest,
emergency delegation, finite expiry and explicit scope. You natively confirm the
scope, time box, reason and mandatory review. The host must use a separately
designated emergency key; aliases of an ordinary key do not qualify.

Every governing layer must enable the emergency tier and notifications. Omitted
emergency lifetime defaults to four hours; use the shortest needed window.
Issue notification failure prevents activation. Use notification failure is
recorded and warned about; an already consumed action may proceed. There is no
automatic delivery retry. A crash can leave consumption without delivery.

The agent applies with the grant ID, then revokes the grant (or waits for expiry)
to open review. A current, unrevoked trust-root principal records an `accepted`,
`remediated` or `rejected` outcome and a nonblank note through the review CLI.
Only the note's digest is retained. You review the evidence and choose the
outcome; the agent must not infer acceptance. This CLI records a signed principal
outcome using the host key; it does not elicit a second native approval form.
Review clears the warning and never restores authority. Secrets, destructive
actions and platform restrictions remain outside emergency approval.

### Verify a proof bundle

> Export the grant's proof bundle and verify it offline against our independently
> pinned root. Tell me its checkpoint time, tier and limits before using it.

The agent checkpoints the existing ledger, exports `AuthorizationBundle.v1`, and
verifies its signatures, inclusion, delegation, revocations and time bounds.
You confirm the trusted source of the root and whether the snapshot is fresh
enough for the decision. Reading a proof needs no native grant confirmation.
The sender's bundled root cannot establish its own trust. An offline snapshot
cannot reveal later revocations. Verification neither consumes a use nor proves
execution. The worker proof gate accepts standard tier only.

### Revoke a grant or key

> Revoke the researcher's grant now and verify that its old role bundle refuses.
> If the signing key is compromised, prepare a scoped key revocation and root
> rotation for our root custodians to sign offline.

The agent identifies the exact grant and records its signed revocation. You
confirm the ID and intended loss of access through your harness's tool-permission
prompt. If your harness auto-approves tool calls, it shows no prompt, so ask the
agent to name the grant before it revokes. Revocation needs no native form. For key revocation, root
custodians independently confirm and sign the next root under both old and new
thresholds. The agent installs that candidate with the existing updater. A
candidate changing standard delegations also needs administrative native grant
confirmation when the governing ceiling exists. Earlier ordinary signatures can
remain valid outside the declared compromise interval; emergency authority ends
at effective key revocation and retains mandatory review history.

## CLI reference for agents and operators

Run from the approving project. The following examples use Bash variables for
real inputs: set `ROLE_YAML` to an existing absolute YAML path, `ROLE_BUNDLE` to
a new absolute output path, `AGENT`, `REPO`, `ENVIRONMENT` to the exact assignment,
and `GRANT_ID` to the ID returned by native confirmation. Files and IDs are never
created by substituting example text. Unsupported native clients must retry in
a client with MCP form elicitation; headless flags cannot create grants.

### Role commands

```bash
aiwg roles compile "$ROLE_YAML" --preview
aiwg roles compile "$ROLE_YAML" --agent "$AGENT" --repo "$REPO" \
  --environment "$ENVIRONMENT" --grant-id "$GRANT_ID" --output "$ROLE_BUNDLE"
aiwg roles verify --bundle "$ROLE_BUNDLE" --agent "$AGENT" \
  --repo "$REPO" --environment "$ENVIRONMENT"
```

These are all role-operation flags. `--preview` stands alone, compiles without
authority and cannot be combined with assignment flags. `--output` must be
absolute and new. `--bundle` is for verification. Both operations read authority
from this workspace's signed ledger and pinned trust state.

Worker resolution accepts `--role-bundle FILE`, `--agent ID`, `--repo SLUG`,
`--environment NAME`, `--authorization-bundle FILE` and
`--authorization-trust-root FILE`, alongside the worker selection/request flags
documented in [signed roles](../authorization-roles.md). Supplying a proof with a
role requires the same grant ID and signed record hash as that role assignment.
Saved plans and shell handoffs recheck authority before launch.

### Administrative consumers

```bash
aiwg use sdlc --provider claude --dry-run
aiwg refresh --provider claude --skip-update --dry-run
aiwg hooks install --hook pre-commit --dry-run
```

Choose one preview, obtain native confirmation for its action, then repeat its
exact inputs without `--dry-run` and with `--grant "$GRANT_ID"`. Alternatively,
`--authorize DIGEST` selects an existing matching grant. These selectors require
values and are mutually exclusive; neither creates approval. With no configured
administrative/emergency ceiling, existing command behavior applies and a preview
does not establish that administrative authorization is enforced.

| Surface | Authorization-related flags and behavior |
| --- | --- |
| `use` | Bundle operand; `--provider NAME`, `--target DIR`, `--scope project\|user`, `--dry-run`, `--grant ID`, `--authorize DIGEST`; review all additional deployment selections shown by its help. |
| `refresh` (`sync` alias) | `--provider NAME`, `--skip-update`, `--frameworks LIST`, `--dry-run`, `--grant ID`, `--authorize DIGEST`; runs in the current project. |
| `upgrade` (`update` handler) | `--manager PATH`, `--channel NAME`, `--version VERSION`, `--offline`, `--dry-run`, `--grant ID`, `--authorize DIGEST`. Manager asserts the configured manager; it cannot switch installations. |
| `hooks install` | Select `--provider NAME`, `--hook pre-commit\|pre-push`, `--manifest FILE --namespace NAME`, or `--bridge --providers A,B`; `--target DIR`, `--scope project\|user`, `--dry-run`, `--grant ID`, `--authorize DIGEST`, Git `--force` or `--append`. |
| Reviewed config adoption | `config set --project --parallelism FILE --worker-selection FILE --propose FILE`; then `--apply FILE --grant ID` or `--authorize DIGEST`. Recovery uses `--recover --authorize DIGEST`. `--target DIR` selects the project. `--standing-authorization FILE` selects scope but unsigned files confer no authority. |
| Rule/policy config | `config set --project KEY VALUE` for `rules.*` or `authorization.hitl.*` accepts `--dry-run`, `--grant ID`, `--authorize DIGEST`. The rule commands `aiwg rules pin`, `unpin` and `group` take `--no-deploy` instead, which they require when providers are configured; see [administrative authorization](../cli/administrative-authorization.md). |

Administrative categories are `admin.config.apply`, `admin.config.recover`,
`admin.rule.write`, `admin.policy.write`, `admin.delegation.write`, `admin.deploy`
and `admin.hooks.install`. Deployment inputs bind config, source content,
destinations and prior bytes. Drift needs fresh review. Nested hook installers
are covered by an already authorized deployment. External compatibility copies
can refuse with `administrative-resource-outside-project`.

For the complete deployment option lists and the actual handler help:

```bash
aiwg use --help
aiwg refresh --help
aiwg upgrade --help
aiwg hooks --help
aiwg config set --help
```

`upgrade --help` currently reports that detailed update help is unavailable;
the update selections above are implemented by the deployment descriptor and
update handlers. Do not invent options to fill that help gap.

### Authorization lookup, policy and trust

All rows below are subcommands of `aiwg config authorization` (also available
through `aiwg steward authorization`). Every operation accepts `--target DIR`
and `--json`. Tables use `FILE`, `ID`, `TIME`, `SHA256` and `DIGEST` as input
descriptions, not literal commands to copy.

| Operation | Flags / operand |
| --- | --- |
| `inspect`, `validate` | No additional flags. |
| `list` | At most one of `--active`, `--expired`, `--revoked`. |
| `show`, `search` | Grant ID or quoted search text, respectively. |
| `preview`, `explain` | `--action-file FILE`; read-only, no approval. |
| `receipt` | `--action-file FILE`, optional `--effect-file FILE`; signed decision evidence, not execution. |
| `check` | `--action-file FILE`; optional `--effect-file FILE`, or paired `--receipt-file FILE --effect-id ID`. Only `auto-authorized` with verified receipt permits proceeding; this may spend a use. |
| `enable` | `--policy-file FILE`, optional `--dry-run`, `--grant ID` or `--authorize DIGEST`. |
| `revoke` (policy/profile) | Optional `--profile NAME`, `--dry-run`, `--grant ID` or `--authorize DIGEST`; omitting profile disables policy without bypassing a configured admin ceiling. |
| `revoke ID` (grant) | Signed grant revocation; cannot combine with `--profile` or administrative selectors/dry-run. |
| `verify` (ledger) | Rebuilds/checks derived index; integrity failures exit 6, missing index can rebuild successfully. |
| `principals` | Lists pinned principals, delegations and revocations. |
| `delegate` | `--next-root-file FILE --delegation-ref ID`; optional `--dry-run`, `--grant ID` or `--authorize DIGEST`. |
| `revoke-key` | `--next-root-file FILE --key-id SHA256`; same optional administrative flags as `delegate`. |

Action files must come from the host's real execution plan. They cannot
authenticate their own contents or carry session approval. Trust updates require
an offline-signed next root, not a list of keys invented by the agent. Follow
[trust recovery](../security/artifact-trust-operations.md) for dual-threshold
rotation, lost quorum and compromise intervals.

### Proofs and emergency review

Set `PROOF_BUNDLE` to a new JSON output path and `PINNED_ROOT` to the independently
authenticated root file. Checkpoint creation needs the existing host signing key.
Export itself adds no authority. A new ledger record requires another checkpoint.

```bash
aiwg effect checkpoint --subsystem custom
aiwg config authorization export --grant "$GRANT_ID" > "$PROOF_BUNDLE"
aiwg config authorization verify --bundle "$PROOF_BUNDLE" --trust-root "$PINNED_ROOT"
```

`effect checkpoint` accepts common `--subsystem review|job|delivery|custom`,
`--project-dir DIR` and `--format json|text`. Export selects exactly one of
`--grant ID` or `--receipt SHA256`. Bundle verification takes `--bundle FILE`,
optional `--trust-root FILE` and `--at TIME`; omitting the root uses this project's
digest/version pin. Use the real clock for current decisions; `--at` is for
historical evaluation. See [proof results and exit codes](../contracts/authorization-bundles.v1.md).

After revocation/expiry, set `REVIEW_OUTCOME` to the human's choice and
`REVIEW_NOTE` to the human's nonblank review note:

```bash
aiwg config authorization revoke "$GRANT_ID"
aiwg config authorization break-glass review "$GRANT_ID" \
  --outcome "$REVIEW_OUTCOME" --note "$REVIEW_NOTE"
```

`break-glass review` requires ID, `--outcome accepted|remediated|rejected` and
`--note NOTE`; optional `--target DIR`, `--json`. Before expiry/revocation it
refuses. `break-glass issue` validates a proposal and always refuses direct
issuance: required flags are `--scope-file FILE`, `--reason REASON`,
`--expires-at TIME`, `--action-digest SHA256`, `--delegation-ref ID`; optional
`--max-uses N`, `--target DIR`, `--json`. Its scope file contains categories,
targets, environments, resources, verbs and maxImpact. Use native MCP to issue.
Run `aiwg config authorization break-glass --help` to print these flags.
`status` and `doctor` warn about open emergency reviews even after restart.

## Existing projects

Ask the agent to inspect the [HITL configuration](../configuration/hitl-authorization.md)
and pinned principals before changing settings. Existing policy is not migrated
automatically. Decide which governing layers need administrative/emergency
ceilings; arrange offline root signatures and host key custody first. Bootstrap
assumptions and uncovered controls are in the [threat model](../security/tiered-authorization-threat-model.md).

Refresh through the reviewed deployment flow when a ceiling already exists.
Keep the original delivery and threat-assessment settings. Reapprove changed
role assignments; do not copy ledgers to another checkout. Legacy grants retain
their local semantics but lack the principal chain needed for portable proofs.
Review open emergencies and distribute fresh root pins and checkpoints after
revocation. No step disables native harness permissions.

## Titan PIV qualification

Hardware is restricted to strict independent Ed25519 approval proofs. The P-256
root remains external. The helper uses pinned vendor libykcs11 with pure
CKM_EDDSA, one context login/sign, no application retry/reconnect/cache, and
normal/error cleanup. Forced process death cannot execute vendor finalizers;
operator acceptance is not an independent hardware attestation.

Use the [titan operator steps](piv-qualification-operator.md) from a fresh
files-only NSS fixture account. The phase runner measures public capability,
builds a candidate from pinned registry tools, and uses a short-lived in-process
scope confined to that account to break the qualification/enrollment cycle.
There is no provisional qualification file. It drives #5013 external root
attachment, strict enrollment, the existing native MCP role confirmation tool,
public offline bundle verification, byte boundaries, routine operations and
safe failures. Empty Enter at the PIN prompt cancels without a PIN login;
Ctrl-C is not the cancellation instruction.

All required cases must pass and the operator must review the public report.
Only then are the digest-linked report and hardware record stored in the fixed
account qualification directory (0700/0600) and the reference attached through
the existing registry writer. Failed/blocked required cases produce evidence
and a nonzero exit. Unrequested wrong PIN, unavailable successor/history and
the separate lost-quorum exercise remain explicit not-run outcomes with exact
reasons; they never masquerade as passed hardware tests. Required failures
must identify the expected error, zero new grants and unchanged protected
ledger hashes. Unexpected committed grants are reported by ID.

Firmware 5.7.1 remains eligible when the capability probe measures Ed25519;
firmware alone never qualifies it. The successful native lane requires one
form, one PIN prompt and one touch. Routine audit/checkpoint/signer qualification
must count zero approval loads and zero token signs. The separate public
1,024-byte operation requires another explicit PIN/touch; 1,025 bytes refuses
before dispatch. PIN/touch counts are operator observations; load/dispatch
counts are automatic. Synthetic helper/PKCS#11 runs test these contracts and
resolver acceptance without accessing PCSC, a device or the real HOME.
