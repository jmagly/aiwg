---
activation: summary
summary: Check the workspace repository access manifest and the target member configuration before repo or service actions; deny unlisted writes and obtain operator authorization for registration.
bound_to:
  skills:
    - address-issues
    - aiwg-delivery-pr
    - aiwg-issue
    - aiwg-pr
    - aiwg-setup-project
    - commit-and-push
    - dev-builder-audit
    - dev-ci-builder
    - dev-pipeline-audit
    - dev-release-coordinate
    - git-mirror-audit
    - issue-audit
    - issue-auto-sync
    - issue-close
    - issue-comment
    - issue-create
    - issue-driven-al
    - issue-list
    - issue-planner
    - issue-sync
    - issue-update
    - it-asset-sync
    - it-deployment-lifecycle
    - it-dr-test
    - it-identity-audit
    - it-network-state
    - it-provision
    - net-connectivity-test
    - net-dns-check
    - net-vlan-audit
    - ops
    - ops-audit-trail
    - ops-quickref
    - ops-verify
    - pr-review
    - pr-reviewer
    - repo-analyzer
    - repo-maintainer
    - sec-access-snapshot
    - sec-cert-scan
    - sec-luks-verify
    - steward
    - steward-prep-delivery
    - stream-deploy
    - stream-health
    - sys-cert-check
    - sys-fleet-inventory
    - sys-host-audit
enforcement: high
triggers:
  - "register a repo in the workspace manifest"
  - "add a repo to the access manifest"
  - "register a repo"
  - "repo access manifest"
  - "am I allowed to write to this repo"
  - "is this repo authorized"
---

# Respect Repo Access Manifest

**Enforcement Level**: HIGH
Agents must treat tool capability as separate from authorization. The canonical
workspace manifest is `.aiwg/aiwg.config` `workspace` + `repos`. Legacy
`.aiwg/ops/security/repo-access.manifest.yaml` and
`.aiwg/security/repo-access.manifest.yaml` remain compatibility fallbacks.

To **register a repo in the workspace manifest**, add a repo to the access manifest,
or list repositories that are unlisted and therefore denied, use
`aiwg repo-access add | remove | audit`. Registration is an operator decision:
propose the command, do not run it on your own authority.

## Rule

Before reading deeply, editing, committing, pushing, commenting on issues, or taking service actions against a repo path, run or mentally apply:

```bash
aiwg repo-access check --path <repo-or-file> --action <read|write|commit|push|issue-comment|service-action|destructive>
# register a repo in the workspace manifest / add a repo to the access manifest:
aiwg repo-access add --path <p> --name <n> --allow read,write
```

If the repo/path is unlisted, deny by default. Ask the operator to add or update
the manifest before proceeding — the registration command is:

```bash
aiwg repo-access add --path <repo-or-file> --name <name> \
  --allow read,write,commit,push[,issue-comment,service-action] [--notes "..."]
aiwg repo-access remove --name <name>
aiwg repo-access audit   # git repos under the workspace root with no manifest entry
```

Registration is the operator's decision: propose the exact command, do not run it
on your own authority. Preview with `--dry-run`. New entries, additional actions,
path changes and provider changes require direct terminal consent or the existing
administrative approval path (`--grant ID` or `--authorize DIGEST`). Without a
terminal and valid approval, `add` prints the exact change and digest, changes
nothing and exits non-zero. `--yes` is not approval. Narrowing/removal may proceed
without approval. Inspect the recorded approval with `repo-access explain`.

A digest alone does not prove a person approved; never echo a preview digest as
human authority. To require signed grants, configure the existing
`authorization.hitl.tiers.administrative` ceiling for `admin.policy.write` in
every governing policy, then request the exact preview action through
`aiwg_authorization_grant_request` and obtain native MCP human confirmation.
Both selectors use existing signed grants; terminal input cannot bypass that
ceiling. Terminal-only audit records are not cryptographic identity proof.

For every listed member, load that member's own
`.aiwg/aiwg.config`; never reuse the workspace root's delivery, remotes, tracker
actor, or signing policy.

## Semantics

- Tool access is not authorization.
- Unlisted repos are denied for write, commit, push, issue-comment, service-action, and destructive work.
- The effective permission is the intersection of workspace `allowed`, the member config, and narrower repo-local instructions.
- Resolve providers/domains from each member's configured git remotes. Sibling repositories may route to different forges.
- Reject tracker writes by logins in the target member's `remotes.tracker_actor.forbid_actors`.
- Linked git worktrees, including worker and mission worktrees, inherit their listed repository's read/write access and its explicit allowed list for commit, push, issue-comment, service-action, and destructive actions. No separate registration is needed.
- Worktree inheritance requires matching `.git` gitdir, admin `gitdir` back-link, and `commondir` metadata, compared after resolving symlinks using file reads only. A forged or malformed link and worktrees of unlisted repos remain denied.
- An entry's optional `worktrees: none` disables inheritance; `worktrees: [read]` (or another action list) narrows the main entry's allowed actions. Worktrees never widen the main entry's access.
- Repo-local instructions may narrow access, but they cannot expand beyond the manifest.
- Newer operator instructions may narrow permissions immediately and should be reflected in the manifest.
- Adjacent repos may be handoff-only: for example `read` and `issue-comment` allowed, `write` denied.
- Accidental adjacent-repo modifications should not be reverted automatically unless the operator explicitly directs rollback.

## Canonical Manifest Shape

```json
{
  "workspace": { "name": "home", "root": "~/dev" },
  "repos": [
    {
      "name": "aiwg",
      "path": "./aiwg",
      "allowed": ["read", "write", "commit", "push", "issue-comment"]
    },
    {
      "name": "research-papers",
      "path": "/srv/research-papers",
      "allowed": ["read", "issue-comment"]
    }
  ]
}
```

## Legacy Manifest Shape

```yaml
version: "1"
default_policy: deny
repos:
  - name: aiwg
    path: .
    actions: [read, write, commit, push, issue-comment]
  - name: research-papers
    path: ../research-papers
    actions: [read, issue-comment]
    notes: handoff-only; no file edits
```

## Correct Behavior

If asked to edit an adjacent repo that is not listed:

1. Stop before editing.
2. Explain that the manifest denies unlisted repo work.
3. Ask for a manifest update or explicit operator instruction to add the repo,
   quoting the `aiwg repo-access add` command that would register it.

If asked to comment on an issue in a handoff-only repo:

1. Check `issue-comment`.
2. Load that member's `remotes.issue_tracker` and `tracker_actor`.
3. Proceed only if the manifest, route, and actor all allow it.

## Incorrect Behavior

- Editing a sibling repository because the filesystem is writable.
- Pushing to a repo because `git push` is available.
- Treating `AGENTS.md` in the target repo as sufficient authorization when the workspace manifest denies or omits that repo.
