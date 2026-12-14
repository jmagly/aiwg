# Permission and role normalization

AIWG configuration version 1 supports a provider-neutral `authorization`
block. It is a normalization layer, not a replacement for AWS IAM, Microsoft
Entra ID/Azure RBAC, or OpenBao policy engines. The normalized model records
intent once and keeps explicit provider mappings where native identifiers,
conditions, and constraints must survive.

## Design rules

- Every decision defaults to deny. Unknown subjects, roles, permissions,
  resources, and actions fail closed.
- Permissions contain actions and resource types. Roles collect permissions;
  assignments connect typed subjects (`user`, `group`, `service`, or
  `workload`) to roles at explicit resource scopes.
- A role boundary is an intersection. It can narrow a role but cannot grant a
  permission.
- An explicit deny wins over every allow.
- Stable logical resource IDs belong in project configuration. Secret values,
  concrete OpenBao paths, role IDs, and SecretIDs do not. `locator_env` names
  the environment variable through which deployment supplies a locator.
- Provider mappings preserve stable IDs, principals, scopes, resources,
  actions, and conditions. The exporter reports loss instead of claiming a
  perfect translation.

This follows the separation of users, roles, permissions, and role activation
in the [NIST RBAC model](https://csrc.nist.gov/projects/role-based-access-control).
AWS guidance motivates least privilege, explicit deny, and permission-boundary
intersection ([IAM policies](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies.html),
[evaluation logic](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic.html)).
Microsoft's definitions and assignments motivate stable role definitions,
typed principals, and scoped assignments
([Entra custom roles](https://learn.microsoft.com/en-us/entra/identity/role-based-access-control/custom-overview),
[Azure role assignments](https://learn.microsoft.com/en-us/azure/role-based-access-control/role-assignments)).
OpenBao mappings require bounded tokens and SecretIDs and a locator supplied at
runtime ([policies](https://openbao.org/docs/2.5.x/concepts/policies/),
[AppRole](https://openbao.org/api-docs/auth/approle/)).

## Steward migration

Use Steward before and after upgrades:

```sh
aiwg steward permissions audit
aiwg steward permissions migrate --dry-run
aiwg steward permissions migrate --apply
aiwg steward permissions audit
```

Audit detects missing or invalid normalized models, `repos[].allowed`,
`repo_maintainer.tiers`, and both historical repo-access manifest locations.
Migration deterministically converts declared workspace grants, delivery mode,
tracker-cycle comments, and commit-signing enforcement. It never infers an
undeclared repository action. Existing normalized configuration is returned
unchanged, making repeated runs idempotent.

`--dry-run` prints every file it would write and a digest of the whole change, and
changes nothing. `--apply` prints the same change and asks a person in the terminal
to approve it. Without a terminal it stops, and `--yes` does not approve it. It also
stops when a policy requires signed approval: use
[`aiwg config authorization adoption-plan`](../configuration/hitl-authorization.md)
there. If a file changes while you are deciding, nothing is written. A project with no
old permissions gets an empty deny-by-default block, which grants nothing and needs no
approval.

After approval, the old config is saved as
`.aiwg/backups/aiwg.config.permissions-<digest>.bak` and old standalone manifests are
renamed to `*.migrated.bak`. To go back, restore the backup over `.aiwg/aiwg.config`
and run the audit again. Conflicting or unknown references stay errors, and access
stays denied.

## Commit signer

The `delivery.commit-signer` role is deliberately discrete. Its boundary and
assignment name only `secret:commit-signing-key`; the release signing resource
is absent. `ci/vault-commit-signer.hcl` injects the actual OpenBao ACL locator
from `COMMIT_SIGNING_KEY_VAULT_PATH` only during provisioning.

Provision with a one-use, 24-hour SecretID and short-lived tokens:

```sh
node ci/provision-vault-approle.mjs \
  --role aiwg-commit-signer \
  --policy-file ci/vault-commit-signer.hcl \
  --secret-id-ttl 24h \
  --secret-id-num-uses 1 \
  --apply
```

TLS certificate verification is enabled by default. For self-signed CI Vault only,
`VAULT_SKIP_VERIFY=1` (or `true` / `yes`, case-insensitive) disables certificate
verification for every HTTPS request in the provisioning process and prints a
warning to stderr. Use trusted certificates in production; leave this opt-in unset.

The handoff file is mode `0600`; its values must never be logged. A signing
workflow authenticates, reads only the commit key into a temporary
`GNUPGHOME`, verifies the expected commit fingerprint, signs and verifies the
commit, revokes the token, and removes the temporary keyring. Release tags use
their separate release role and key.
