# Signed administrative authorization

Reviewed config and model-preference adoption requires an administrative grant for
`admin.config.apply`. Interrupted adoption recovery uses `admin.config.recover`.
Both commands use the existing signed effect ledger, pinned trust root, HITL policy,
receipts and consumption lock. Break-glass still escalates.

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

Use/refresh/upgrade, rule and role writes, general profile writes, hook installs,
and trust-root delegation changes do not currently expose this digest gate. This
change does not add partial enforcement to those commands. Trust-root changes
continue to require their existing offline signatures and root transition thresholds.

Every written config copy is part of the descriptor resource set. A compatibility
copy outside the project refuses with `administrative-resource-outside-project`: the
current descriptor schema only expresses repository-relative resources. Move that
copy inside the project before requesting a grant for this flow.
