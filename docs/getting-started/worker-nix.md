# Nix entry points in Codex workers

> **First time using AIWG?** Begin with [Install, Connect, and Verify](install-connect-verify.md).

Keep the project's declared test entry point, for example
`nix run .#test -- tests/example.py`. A host Python interpreter can differ from
the flake environment and does not verify that entry point.

In your existing `parallelism.clis.codex` entry, optionally add:

```json
{
  "extraWritableRoots": ["~/.cache/nix"],
  "nixDaemonSocket": true
}
```

Both options are off by default. The CLI entry still needs its existing adapter,
accountScope and quotaScope. Only `providers:codex` accepts these options, including
named installations using that adapter. Use a `workspace-write` group sandbox.

Roots must be absolute or `~/`-relative directory paths. AIWG expands `~`, resolves
symlinks, rejects HOME itself and its ancestors, system directories, other users'
homes and overly broad roots (such as `/`, `/tmp`, `/var` and `/nix`). The cache
must exist before qualification. Do not grant write access to the full home
directory. Qualification also rejects roots containing installed worker code or
its approval store. Input and final-output paths remain scoped to the worktree.

The socket option permits only `/nix/var/nix/daemon-socket/socket`; it cannot name
Docker, SSH-agent or arbitrary Unix sockets. It requires Codex 0.163.0 or newer
within the existing supported profile range. The renderer uses the CLI's native
`--add-dir` flags plus a fixed named permissions profile with the network-proxy
boundary enabled and no allowed HTTP domains. It never enables unrestricted
network access or all Unix sockets. Host Codex help was inspected on 0.163.0;
permissions were checked with model-free sandbox commands.

After editing, run:

```bash
aiwg doctor --probe-workers --qualify --cli codex --yes
```

This explicitly approves the installed worker settings. In a workdir containing
`flake.nix`, doctor also runs bounded, model-free, offline store and flake-metadata
checks in the selected sandbox. It does not run project tests or update the flake
lockfile. Other workdirs get no Nix probe. External sandbox policies are skipped.
JSON qualification results include `codexSandboxChecks[].nix`; failures also
include `finding: "nix: unavailable-in-sandbox"`. The finding is advisory and does
not block an otherwise valid worker approval.

The expanded cache and socket permissions are part of the signed qualification
scope. Adding, removing or changing them invalidates the old approval; requalify
and run `aiwg models resolve` again before launching. Saved invocations also
recheck their qualification digest.

On titan with Codex 0.163.0, the restricted proxy sandbox blocked Nix Unix-socket
creation during a model-free manual check. Cache access alone cannot repair that
host limitation. Treat an unavailable finding as a requirement for conductor-side
verification: run the exact Nix test command outside the worker sandbox, capture
its exit code and output, and compare those with worker claims. Do the same when
offline dependencies are unavailable. A passing readiness probe still does not
prove that a project's tests pass.
