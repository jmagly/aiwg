# Signed administrative authorization

Reviewed config and model-preference adoption requires an administrative grant for
`admin.config.apply`. Interrupted adoption recovery uses `admin.config.recover`.
Both commands use the existing signed effect ledger, pinned trust root, HITL policy,
receipts and consumption lock. The emergency tier is described below.

1. Create a proposal with `aiwg config set --project ... --propose review.json`.
2. Review the proposal and its `digest`. Configure `authorization.hitl.tiers.administrative`
   with the exact category, `maxLifetimeSeconds` and `threshold`. Every governing
   workspace/member policy must permit the category. Optional `maxUses` defaults to 1.
3. Request a grant through `aiwg_authorization_grant_request` on a client supporting
   native MCP form elicitation. Supply `tier: "administrative"`, `actionDigest` equal
   to the proposal digest and `delegationRef` referencing an administrative delegation.
   The host key must belong to a principal covered by that delegation at signing time.
   Supply the exact category, resource paths (`.aiwg/aiwg.config`, `models.json`),
   verb (`apply` or `recover`), `local` environment and `repo:<configured effects project>`
   target. The host adds governing workspace bindings. Use a finite expiry within
   the admin lifetime ceiling and `maxImpact: "medium"`.
4. Explicitly confirm the native question. Text claims, unsupported clients and
   declined questions create no grant. There is no CLI flag that fabricates confirmation.
5. Run `aiwg config set --project --apply review.json --grant <grantId>`.
   Interactively, `--authorize <digest>` resolves an existing matching signed grant;
   if none exists, it escalates with instructions to request native confirmation.

A threshold greater than one requires matching grants from distinct signing keys,
principals and trust-root independence groups. Each approval must independently cover the exact action and remain
valid. The receipt links the primary grant and every threshold approval. A single
use record consumes the input digest under the existing authorization lock, so
issuing a new grant for the same digest does not reset its use count. Purged usage
history fails closed. Policy can explicitly allow additional uses; grant limits
can further restrict that allowance. Failed dispatch after consumption may require
a newly reviewed proposal or an explicit policy use allowance.

`--standing-authorization FILE` remains a scope selector for compatible reviewed
adoption flows; unsigned files alone no longer authorize the write. Scripts should
use `--grant`. Missing flag values produce errors without prompting.

Project rule configuration, HITL policy/profile changes and standard-tier delegation
changes also use this resolver when a governing policy configures
`tiers.administrative`. Projects without that ceiling retain their existing behavior.
A disabled or expired policy that still contains the ceiling refuses through the
resolver; disabling HITL does not turn off this gate.

The additional categories are `admin.rule.write`, `admin.policy.write` and
`admin.delegation.write`. Preview the desired change, then request native confirmation
for the returned `action` and `inputDigest`:

```bash
aiwg rules pin --all --no-deploy --dry-run --json
aiwg config set --project rules.inline_budget_tokens 32000 --dry-run
aiwg config authorization enable --policy-file policy.json --dry-run
aiwg config authorization revoke --profile bounded --dry-run
aiwg config authorization delegate --next-root-file next.json --delegation-ref child --dry-run
aiwg repo-access add --path ../other --name other --allow read,write --dry-run
```

Repeat the same command without `--dry-run`, adding `--grant ID` or
`--authorize DIGEST`. Neither selector creates a grant. Policy changes authorize
against the current policy before publishing the new one. The digest includes
both config copies and their previous bytes.

Repository additions and widening always require approval. Without an
administrative ceiling, `repo-access add` requires direct terminal consent;
headless use refuses. To require signed approval even at a terminal, configure
`tiers.administrative` for `admin.policy.write` and use the native grant flow
above. `--authorize DIGEST` only selects an existing signed grant: a digest alone
does not prove a person approved. Narrowing and removal remain unprompted.
`repo-access explain` displays the recorded terminal identity or signed receipt.

When providers are configured, rule pin/unpin/group writes require `--no-deploy`
under this ceiling. Automatic projection refuses before writing with
`administrative-rule-projection-plan-unavailable`: the startup budget preview
does not expose every affected resource or the sealed promoted outputs.

Standard-delegation edits in any next-root candidate, including `revoke-key`,
bind the exact signed candidate root and prior pinned state, retaining
the existing offline signatures and dual root-transition thresholds. Advancing
the monotonic trust clock is execution metadata, represented in the reviewed plan
as `advance-to-execution-clock`.

Deployment commands also require `admin.deploy` when a governing policy contains
`tiers.administrative`. This includes `aiwg use`, `aiwg refresh` (and `sync`),
framework refresh, `aiwg upgrade` and `aiwg update`. A disabled, expired or revoked
ceiling still refuses through the existing resolver.

```bash
aiwg use sdlc --provider claude --dry-run
aiwg refresh --provider claude --skip-update --dry-run
aiwg upgrade --channel next --version 2026.12.3 --offline --dry-run
```

The preview returns `descriptor`, `inputDigest` and the exact `action` to submit
for native confirmation. Repeat the same inputs without `--dry-run`, adding
`--grant ID` or `--authorize DIGEST`. Both selectors require a value and use
existing grants; neither selector prompts or creates approval. A missing grant
or a digest mismatch refuses before initialization, ignore-file edits, indexes,
registries, package updates, user settings, startup migrations or telemetry.
Successful authorization consumes the grant before entering the command. If
execution subsequently fails, the grant remains consumed.

The canonical intent includes the command; sorted flags; resolved target and
providers; bundle aliases, dependencies, additive bundles and workspace profiles;
concrete `--copy`, declaration and Cockpit dispatch; source content identity;
project and governing config digests; local bundle sources; user destinations;
and the installed package version. Protected resource credentials contribute only
selector names or file paths, never bearer values. Timestamp-bearing generated
output is deliberately excluded: dry-run and apply independently compute the
same intent for the same inputs. Source or config changes require a fresh review.
A retained provider preparation session calls `review()` before commit; drift in
a reviewed stage refuses instead of silently preparing a replacement.

Upgrade/update intents also bind the canonical installation manager, channel,
offline selection and requested version. `--manager PATH` asserts the already
configured canonical manager; it cannot switch installations. `--channel NAME`
and `--version VERSION` select the requested update; the existing mode-specific
`--offline` selection is bound as well. **Future package bytes are unknown at review time.** The grant
covers the normalized update request, not a claim about future downloaded bytes.
The existing distribution verification still applies. Source installations retain
their existing manual-update behavior.

Without an administrative ceiling, deployment commands keep their existing output
and preparation path; no intent hashing or extra provider preparation runs.
General MCP/writer profiles and signed-role writes retain their existing owners.

Every written config copy is part of the descriptor resource set. A compatibility
copy outside the project refuses with `administrative-resource-outside-project`: the
current descriptor schema only expresses repository-relative resources. Move that
copy inside the project before requesting a grant for this flow.

The `GitHookInstaller` API additionally gates `pre-commit` and `pre-push` installs
with `admin.hooks.install` when the administrative ceiling is configured. Its
options accept `grantId`, `digest` and `dryRun`; previews expose the exact hook
bytes, executable mode, previous content digest and ancestor identity. Append
plans include the existing hook content. Linked destinations refuse before any
write. Successful receipts use the same grant and consumption ledger as the
config consumers. Standalone callers can use `aiwg hooks install --hook pre-commit|pre-push`.

Provider preparation sessions expose `review()` for the retained staged outputs,
preimages and anchors. Calling it disables automatic stale-plan retries for that
session: drift refuses instead of preparing an unreviewed replacement. The caller
must retain the reviewed session through authorization and apply. This review API
alone does not authorize or protect a deployment command.

Standalone Claude installers, manifest hook registrations, provider user-hook
helpers, Muse's synchronous installers and cross-provider bridge entry points use
`admin.hooks.install`. They prepare destinations and preimages (plus source and
interpreter identities for bridge plans) before consumption. An already authorized
`admin.deploy` invocation covers its nested installers without another grant.
The synchronous compatibility transport calls the same administrative adapter and
ledger; it never creates a grant or exposes an environment-based bypass.

```bash
aiwg hooks install --provider claude --target /path/to/project --dry-run
aiwg hooks install --provider codex --scope user --dry-run
aiwg hooks install --provider muse --dry-run
aiwg hooks install --manifest hooks.json --namespace demo --dry-run
aiwg hooks install --bridge --providers codex,cursor --dry-run
aiwg hooks install --hook pre-commit --append --dry-run
```

Repeat the reviewed hook command with `--grant ID` or `--authorize DIGEST`.
The programmatic options are `grantId`, `digest`, `dryRun` and, when the destination
is a provider user home, `authorizationProject` naming the governing project.
Backups keep execution-time names; their backup operation and source preimage are
bound to the intent. Hook destinations reached through symlink ancestors refuse.

## Emergency break-glass lifecycle

A configured `authorization.hitl.tiers.break-glass` enables emergency grants through
these same administrative consumers. It can cover an admin action blocked by policy
`deny` or `requireReview`, but requires an enabled, current governing policy and a
break-glass ceiling in **every** governing layer. Without that tier, behavior is
unchanged. Secret values, credential paths, exfiltration, destructive actions and
platform/harness prompts continue to escalate; break-glass cannot cover them.

Example tier configuration:

```json
{
  "categories": ["admin.rule.write", "admin.policy.write"],
  "maxLifetimeSeconds": 14400,
  "threshold": 1,
  "maxUses": 1,
  "notifications": [
    {"type": "activity-log"},
    {"type": "webhook", "url": "https://operator.example/emergency", "secretEnv": "AIWG_EMERGENCY_WEBHOOK_SECRET"}
  ]
}
```

Omitting `maxLifetimeSeconds` on this tier defaults to four hours. The tightest
lifetime/use ceiling and greatest threshold across layers apply. Notifications
must be configured in every layer; all distinct configured channels receive issue
and use events. Supported channels are the existing activity-log storage surface
and HTTPS webhooks using the A2A `x-aiwg-signature` HMAC convention
(`t=SECONDS,v1=HMAC_SHA256(SECRET,SECONDS + "." + BODY)`). The environment variable
names a host-held secret; configuration never contains that secret. Events carry
grant IDs, timestamps, and use receipt effect IDs. They omit the reason and raw
scope. Notification delivery attempts and success/failure are signed ledger effects.
The A2A receiver itself handles executor StreamResponse events, so operator
endpoints should verify its signature convention and handle the
`authorization.break-glass.issue` / `authorization.break-glass.use` event vocabulary.
Existing issue/mailbox escalation transports are not authorization channels in this
slice; an operator webhook can route events to those systems.

1. Preview the blocked administrative action with its existing `--dry-run` flow.
2. Use a trust-root principal delegated **only** `break-glass` authorization. Its
   public key must be separate from every standard/admin signer (including aliases
   of the same key). The existing trust-root updater installs offline-signed root
   transitions; no new key store is introduced. Thresholds above one require
   independent emergency principals/keys/groups, with matching action digests.
3. Request `aiwg_authorization_grant_request` with `tier: "break-glass"`, a nonblank
   `reason`, the preview `actionDigest`, `delegationRef`, finite `expiresAt`, and
   explicit categories, targets (`repo:NAME`), environments, resource patterns,
   verbs and `maxImpact`. The host adds workspace bindings and shows the complete
   scope, reason, time box and mandatory review in the native confirmation.
4. Explicitly confirm the native MCP form. Agents, issue text, model output and
   unsupported/headless clients cannot create grants. The CLI proposal entry point
   validates flags and directs the operator to that native tool; it always refuses
   to issue directly:

   ```bash
   aiwg config authorization break-glass issue --scope-file scope.json \
     --reason 'Repair blocked policy' --expires-at 2026-12-10T21:00:00Z \
     --action-digest sha256:YOUR_PREVIEW_DIGEST --delegation-ref emergency
   ```

   `scope.json` contains categories, targets, environments, resources, verbs and
   maxImpact. Optional `--max-uses N` selects a bounded use count. Missing values
   are errors; no CLI prompt or `--yes` can manufacture native confirmation.
5. Run the original administrative command with `--grant ID`. Every consumption
   checks scope, digest, current authority, revocation, expiry and use bounds
   under the existing authorization lock, writes a `HitlReceipt` with tier
   `break-glass` linked to all approvals, consumes it once, and notifies channels.
   Policy and grant limits default to one use per digest. A new grant does not
   reset the existing digest use count. Receipt replay cannot repeat a use.

Issue notification failure is **fail-closed**: no active grant is recorded. A
successful delivery can therefore describe an issuance attempt that subsequently
fails signing or revalidation; the signed grant is the authority. Use notification
failure is **record-and-warn**: the signed failed delivery record and stderr warning
remain, and the verified consumed action may proceed. Failure to persist either
consumption or notification evidence fails closed. There is no silent success or
automatic notification retry. A host crash between consumption and delivery may
leave a consumed receipt without delivery; the consumption record supports audit.

Expiry or `aiwg config authorization revoke ID` removes authority and opens its
mandatory review. A signed scheduled review is stored beside the grant in the
existing effect ledger. Its open state is derived from signed expiry/revocation
history, so it opens even with no daemon running. The grant's own signed review
requirement recovers an interrupted schedule append. A trust-root key revocation
ends active break-glass authority at its effective time, retaining its signed
history for review even when issuance predates revocation. Standard-tier historical
signature semantics remain unchanged. Delegation removal also retains review history.
`aiwg status` (including `--probe --json`) and `aiwg doctor` warn about open reviews.
Reads do not need signing keys or write a new database. Reviews survive restart and
policy removal. If trust/ledger verification is unavailable, health warns instead
of treating unknown records as reviewed.

A principal whose current public key belongs to the pinned trust root records the
outcome with an existing host signing key:

```bash
aiwg config authorization break-glass review GRANT_ID \
  --outcome accepted --note 'Reviewed the emergency repair and follow-up controls'
```

Outcomes are `accepted`, `remediated` or `rejected`. A nonblank `--note` is required;
only its digest is retained. The signed outcome receipt binds the grant effect,
record hash, outcome, principal and signing key. Pre-expiry reviews and unknown or
revoked review keys refuse. An outcome clears the review warning, never restores
authority. Inspect grant IDs with `aiwg config authorization list --json`.
