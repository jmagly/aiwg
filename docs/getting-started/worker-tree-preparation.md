# Prepare a direct worker worktree

> **First time using AIWG?** Begin with [Install, Connect, and Verify](install-connect-verify.md).

From the control workspace, run:

```bash
aiwg ralph-external --prepare-worker-tree /absolute/writer-a --branch writer-a --base origin/main
```

Use `--from /absolute/control` when invoking from another directory. Preparation
requires the control workspace's local `aiwg.config` with worker dispatch enabled
and its `models.json` policy. The base must resolve to a local commit; preparation
does not fetch. The branch must be new and the destination must not already exist.

This extends `ralph-external`; it creates no Mission, scheduler or new command
family. Preparation projects the control's `parallelism` settings and model policy,
keeps the base's unrelated project settings, assigns a distinct effect signing
account and project scope, initializes the existing delivery keyring, adds runtime
excludes, and finishes with `doctor --probe-workers --qualify --yes --json` in the
new tree. Qualification uses the existing bounded CLI probes and approvals; it
makes no paid model calls. The command authorizes recording those local approvals.

The control's effect-key provider type and service are preserved. A file provider
gets a new private key in the worktree's Git metadata; its control key is never
copied. The default provider uses the existing OS credential store with a distinct
account. The control's artifact-root pointer is never copied. Bases containing an
artifact-root pointer, or an active `AIWG_ARTIFACTS_PATH` override, block preparation
to prevent accidentally sharing a ledger.

Concurrent preparations in the same repository serialize internally using the
existing owner-lock mechanism in the Git common directory, including key setup
and qualification. A bounded wait reports `blocked` if another preparation holds
the lock too long. Proven dead owners can be reclaimed; live or unverifiable
owners remain protected.

A successful command prints one `ready` line. Resolve from the prepared tree:

```bash
cd /absolute/writer-a
aiwg models resolve --role coding --task implementation --group workers \
  --brief /absolute/brief.txt --workdir /absolute/writer-a \
  --final-output /absolute/writer-a/result.json --transport shell --format shell
```

Use your configured group and role. Eligibility still depends on the policy,
installed CLI, model observations and available host capacity. No worker launches
as part of preparation. The one-launch-per-tree rule continues to apply.

Tracked projections use `skip-worktree`; untracked projections and runtime outputs
use Git's `info/exclude`. `git add -A` does not stage them. Git metadata stores a
content receipt. Repeating the same preparation reports `ready ... unchanged`;
changed source settings, projected content, branch/base or index protection report
`blocked` with drift and preserve the files. Preparation never refreshes an edited
projection automatically. Failed qualification retains the tree for diagnosis;
retrying unchanged inputs resumes preparation.

To remove a prepared tree, run from its control workspace:

```bash
aiwg ralph-external --remove-worker-tree /absolute/writer-a
```

Removal refuses modified projections and dirty tracked or untracked work. It
revokes only that workspace's approvals, deletes its effect-key account and removes
the worktree and receipt. Repeating removal of an absent tree succeeds. The branch
remains available for review; there is no force-removal option. Unmanaged paths are
never adopted or deleted.

For dispatch configuration and limits, see
`$AIWG_ROOT/docs/getting-started/worker-dispatch.md`.
