# Workspace Repository Access

AIWG treats filesystem/tool capability and repository authorization as separate
things. A writable clone is not automatically authorized for edits, commits,
pushes, tracker comments, service actions, or destructive work.

## Canonical manifest

The preferred manifest is the workspace root's `.aiwg/aiwg.config`:

```json
{
  "version": "1",
  "providers": ["codex"],
  "installed": {},
  "scripts": {},
  "workspace": {
    "name": "home",
    "root": "~/dev"
  },
  "repos": [
    {
      "name": "aiwg",
      "path": "./aiwg",
      "allowed": ["read", "write", "commit", "push", "issue-comment"]
    },
    {
      "name": "sysops",
      "path": "/srv/ops/sysops",
      "provider": "gitea",
      "allowed": ["read", "issue-comment"],
      "notes": "handoff-only"
    }
  ]
}
```

Relative member paths resolve from `workspace.root`, or from the repository
containing the workspace config when `workspace.root` is absent. Absolute paths
may point anywhere on the system.

Each member has its own `<member>/.aiwg/aiwg.config`. That member config—not the
workspace root config—controls:

- `delivery`, including branch mode, default branch, committer, commit signing,
  and distinct release-tag signing;
- `remotes.primary`, `remotes.issue_tracker`, and `remotes.ci`;
- `remotes.tracker_actor`, including `forbid_actors`;
- `remotes.transport`, including the authenticated forge login, protocol,
  project helper, and public SSH key fingerprint;
- issue taxonomy and other repo-local policy.

Remote URLs are read from the member clone, so provider and domain routing is
per member. The optional `repos[].provider` field is only a hint for self-hosted
domains whose forge type cannot be identified from the URL; a detectable URL
takes precedence.

## Authorization semantics

The effective permission is an intersection:

1. the target must resolve to a listed workspace member;
2. `repos[].allowed` must contain the operation;
3. the member's own config must permit and correctly route the workflow;
4. repo-local instructions may narrow access further.

Unlisted paths and unlisted actions deny by default, regardless of filesystem
writability or which tools are available.

Allowed operations:

- `read`
- `write`
- `commit`
- `push`
- `issue-comment`
- `service-action`
- `destructive`

## Linked git worktrees

Linked worktrees of listed repositories inherit the main entry's access, including
read and write when allowed there. Commit, push, tracker, service and destructive
actions still require the main entry's explicit `allowed` permission. Worker and
mission worktrees use this same rule without separate manifest entries.

Set `"worktrees": "none"` on a repo entry to disable inheritance, or
`"worktrees": ["read"]` to permit only reads in its worktrees. An action list is
intersected with the main entry's `allowed` list; repo-local instructions may
narrow access further. An empty list denies all worktree actions.

Checks resolve symlinks and validate the worktree's `.git` file, the main
repository's `.git/worktrees/<id>/gitdir` back-link, and its `commondir` using
file reads only, without executing git or reading repository configuration.
Missing or malformed links and worktrees of unlisted repositories stay denied.
The decision names both the entry and worktree, for example
`repo 'aiwg' (worktree /var/tmp/aiwg-wt-feature) allows write`.
A check started inside a linked worktree can discover its main checkout's manifest;
workspace back-references and `AIWG_WORKSPACE` also remain available. MCP worker
requests retain their separate served-root and conductor-worktree boundaries.

## External member discovery

An absolute member can be resolved when a command starts from the workspace root
or receives that root explicitly. If commands also start directly inside the
external member, add a back-reference to the member config:

```json
{
  "workspace": {
    "member_of": "/home/me/dev/workspace-root"
  }
}
```

`AIWG_WORKSPACE=/home/me/dev/workspace-root` is the explicit process-level
alternative. A `member_of` config cannot also declare `repos`.

## CLI

```bash
aiwg repo-access list
aiwg repo-access status
aiwg repo-access explain --path /srv/ops/sysops
aiwg repo-access check --path /srv/ops/sysops --action issue-comment
aiwg repo-access check --path /srv/ops/sysops --action write
```

`list` and `status` show each member's resolved provider/domain, delivery mode,
tracker route, config path, and drift. `check` exits `0` for allowed, `1` for
denied, and `2` for invalid manifests or usage.

If no manifest is configured, `check` exits `2` and names the canonical
`.aiwg/aiwg.config` `workspace` + `repos` blocks, the legacy YAML fallbacks,
and the registration command. With operator authorization, register the repo
in an existing project config:

```bash
aiwg repo-access add --path /srv/ops/sysops --name sysops --allow read,issue-comment
aiwg repo-access add --path /srv/ops/sysops --name sysops --allow read,issue-comment --dry-run
```

`add` writes `repos` entries to `.aiwg/aiwg.config`; it does not create a legacy
YAML manifest. The config must already exist. Grant only the authorized actions.

### Approval before registration or widening

New entries, additional actions (including `read` and `destructive`), path changes,
and provider changes require approval. `add` prints the exact candidate change,
previous file digests and an `inputDigest` before approval. Without a terminal or
valid approval it exits non-zero and leaves the config unchanged. `--dry-run`
previews without writing or prompting; narrowing actions and `remove` need no
approval. `--yes` does not approve repository access.

With an interactive terminal and no administrative ceiling, AIWG asks the person
directly, defaulting to no. A timeout, EOF, cancellation or decline grants nothing.
The entry records the local OS account, time, method and digest in `approval`;
`repo-access explain --path <repo>` shows that record. This terminal record is an
audit note, not cryptographic proof of identity; a process with a pseudo-terminal
can imitate terminal input.

To **require a signed grant**, configure the existing
`authorization.hitl.tiers.administrative` ceiling to cover `admin.policy.write`
in every governing workspace/member policy, with its pinned trust root and
administrative delegation. Preview with `--dry-run`, request
`aiwg_authorization_grant_request` with tier `administrative`, the returned
`action` scope and `actionDigest: inputDigest`, then have the person accept the
native MCP confirmation. Repeat the identical command with `--grant ID` or
`--authorize DIGEST`. Both selectors resolve existing signed grants; neither
creates one. A digest alone does not prove a person approved. Under a configured
ceiling a terminal answer cannot replace the signed grant, and disabled or expired
policies still refuse. See [administrative authorization](../cli/administrative-authorization.md).

The shared administrative resolver checks the current policy, exact digest,
scope, signature, expiry, revocation and use count. The entry records its approval
receipt; the signed receipt links the approving principal/grant. Narrowing retains
the previous approval as history. Legacy/manual entries report approval as
unrecorded. Editing an audit note by hand does not create a signed approval.

The existing config loader validates the complete candidate before publication.
When no workspace block exists, the preview includes a new block with the project
directory name and `root: "."`. Member back-references cannot register repos;
use the workspace root. Invalid candidates leave the file byte-identical.

Caller trace: the private `addRepo` function is called only by the `repo-access
add` dispatcher, which always enters this approval path. Setup project/guided
setup and workspace status/migration do not call it or register canonical `repos`;
they retain their existing approvals. Scripts or setup manifests invoking
`repo-access add` get the same prompt or signed-grant requirement; a surrounding
`--yes` does not transfer approval. The ops registry adapter is a compatibility
inventory, not a canonical registration caller or an additional authorization
source. Itops edits remain operator-managed as described below.

## Itops control workspaces

A control workspace can instead declare `config/workspace.yaml` with
`apiVersion: workspace.aiwg.io/v1`, `kind: WorkspaceSpec`, and
`spec.repositories[]` entries with `name`, `remote`, and `role`. Member paths
default to `spec.layout.repoRoot` (default `repos`) joined with each name,
relative to the control workspace root. Explicit entry paths are also accepted.
The older top-level `repos[]` list of `name`/`path` objects remains supported.
If present, `config/repository-routing.yaml` contributes `repositories[]`
entries with `name`/`path`. Canonical `.aiwg/aiwg.config` repos take precedence.

Declared members default to `read,write`. Explicit `allowed` actions narrow or
replace that default; when both files describe a member, their permissions are
intersected. Push, commit, and other actions require explicit permission.
Conflicting identities and malformed declarations fail closed. Unlisted paths
remain denied.

`list`, `status`, `check`, and `explain` read these declarations, including from
nested member directories or through `AIWG_WORKSPACE`/`workspace.member_of`.
`audit` also checks git repositories immediately under `repos/`.
`add` and `remove` refuse to modify these externally managed files (exit `2`)
and name both exact paths. `add` prints the membership edit and requested actions
for operator review; it never creates a competing JSON manifest. Review explicit
permission restrictions before applying an edit, especially when requested
permissions differ from the read/write default.

## Legacy manifest compatibility

Existing YAML manifests remain supported when the nearest workspace config does
not declare `repos`:

```text
.aiwg/ops/security/repo-access.manifest.yaml
.aiwg/security/repo-access.manifest.yaml
```

```yaml
version: "1"
default_policy: deny
repos:
  - name: project
    path: .
    actions: [read, write, commit, push, issue-comment]
```

When both formats exist, `.aiwg/aiwg.config` is authoritative. Migrate by
copying each YAML `repos[]` entry into the root config, renaming `actions` to
`allowed`, adding `workspace.name`, and then removing the YAML file after
`aiwg repo-access status` reports the expected members.

## Ops workspace compatibility

`aiwg ops` remains an ops-framework specialization. Its registry adapts to the
same `workspace`/`repos` shape; when a canonical workspace config is present,
ops pushes use each member's configured primary remote/default branch and honor
the member's `push` capability. The user-level ops registry is not a second
authorization source.

The `respect-repo-access-manifest` rule requires this preflight for all
cross-repository operations and mutations.
