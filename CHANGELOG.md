# Changelog

All notable changes to AIWG project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project uses [Calendar Versioning (CalVer)](https://calver.org/) with npm-compatible format (`YYYY.M.PATCH`).

## [2026.12.8] - 2026-12-30

You can sign a set of rehearsal answers or approve the adoption of existing routine file keys on a separate machine. A trusted Linux host can then finish the approved task without terminal prompts.

### Added

- **Signed operator decision records (#5174).** Use `aiwg effect decision plan`, `record` and `verify` to [record a batch of reversible rehearsal answers](docs/contracts/operator-decision-audit.v1.md#detached-rehearsal-decisions). A person signs the ordered batch. The enrolled host signs one audit entry per answer, omitting both the question ID and the answer. Recording grants no permissions, runs no actions and cannot approve production work or key adoption. Verification checks the full batch and chain against private receipts on the original host at the original project and audit paths. Older unsigned records remain unsigned.
- **[Adopt existing routine file keys without terminal prompts](docs/cli/trust-reference.md#detached-file-key-adoption) (#5173).** Start from the adoption command printed by `aiwg effect keys status --workspace "$PWD"`. Use `--plan` in place of `--interactive` and `--dry-run`. A person must review and sign that exact plan with a separate approval key. The host can then apply it with `--apply-plan` and `--approval` within the 15-minute window. This registers existing Ed25519 files and creates no keys or ledgers. An interrupted adoption can be checked and recovered.
- Both workflows require an administrator to install the approver’s public key and assign a unique host ID. Each signed plan includes that ID. Use the [policy update lock](docs/cli/trust-reference.md#detached-file-key-adoption) for every policy change, including revocation.

### Fixed

- Fixed 26 links in the web catalog so readers can open setup guides, worked examples, and reference documentation.
- The host-hardening example now uses a documentation-only IP address. The CLI reference and quickstart use example.com hostnames for sample services (#5175).

### Security

- Updated `js-yaml` to 4.3.3 and `ws` to 8.23.4 to fix security issues in YAML parsing and WebSocket dependencies (#5176).

### Known limits

- An unrestricted program running as the same operating-system user can use a person's signed approval once to carry out the exact approved action. It cannot change the action or approve a different one. Use operating-system restrictions for programs you do not trust.
- Such a program can restore older copies of local files, potentially allowing a used approval to be used again before it expires. AIWG does not store these records in a separate protected service.

## [2026.12.7] - 2026-12-30

You can now check which keys a project uses and keep your approval key separate from the one that signs everyday records. AIWG also asks before converting old permissions and tells you when it can't repair a project skill's header.

File keys are still the default. You can use one key file for everyday records and a separate key file for approvals.

### Added

- **A signing key check for each project (#5042, #5051, #5123).** `aiwg effect keys status --workspace "$PWD"` shows where the keys are kept, whether they work and what they can approve. It changes nothing. Each machine now records which keys each project may use. If an older project needs to register its key, the check prints the [adoption command](docs/security/artifact-trust-operations.md#adopt-after-upgrading).
- **Separate keys for approvals (#5074, #5138).** With [strict approvals](docs/security/artifact-trust-operations.md#enable-strict-independent-approvals), the key that signs routine records cannot approve work. Switching to strict approvals is one-way. The preview lists earlier grants that need approval again.
- **Hardware signing with a YubiKey 5 (PIV) is a new advanced option for approvals.** Qualify your key on a supported Linux machine. Each approval needs a PIN and a touch. If an OS update changes a pinned library, you must requalify your hardware setup (#5140).
- **OpenBao transit is an advanced option for routine signing (#5067, #5136).** Once you qualify the setup, OpenBao signs records on the server and the private key stays there. Strict approvals still need a separate key. See [key storage options](docs/security/key-storage-options.md).
- **More than one key for a role (#5054, #5118).** You can name several registered keys in one delegation, inspect the proposed trust root before signing it and [replace an expired root](docs/security/artifact-trust-operations.md#repin-an-expired-accepted-root).
- **[Set up signed roles for the first time](docs/guides/signed-roles-setup.md) (#5033).** The guide shows how to use the default private key files, qualify live role hooks, revoke a role and replace an approval key. The full walkthrough ran on 2026-12-29. On 2026-12-30, #5155 output reuse checks passed. After live hook requalification on #5166 build `0b61b7c5c`, sequential Claude reads confirmed access to `docs/intro.md` and denial of `WORKSPACE.md`.
- [Venice reviews through Pi](docs/getting-started/worker-dispatch.md#optional-venice-reviews-through-pi) support DeepSeek V4.1 Flash with Pi 1.12.0 (#5154). Paid dispatch requires a project data class that allows remote processing and records a per-token billing attempt before launch.

### Changed

- **AIWG asks before converting old permissions (#5018).** `aiwg steward permissions migrate --apply` shows every change and asks in the terminal before writing. It stops without a terminal, and `--yes` cannot approve it. If your policy requires signed approval, use the [adoption plan](docs/configuration/hitl-authorization.md#move-an-older-project-to-the-current-authorization-model).
- **Linked Git worktrees inherit repository access (#5043).** A listed repository's permissions now apply to its linked worktrees. Set `"worktrees": "none"` to turn this off or [list the actions to keep](docs/security/repo-access-manifest.md#linked-git-worktrees).
- **Claude Code keeps its own commands (#5027).** Eight AIWG skills now have an `aiwg-` prefix so that commands such as `/config` and `/export` work again. Updates replace unchanged AIWG copies and flag edited ones for review.
- AIWG no longer installs the obsolete `aiwg-permissions` hook, which had no effect in current Claude Code (#5019).
- `aiwg doctor` runs its discovery checks together. The CLI compiles shared validators on first use (#5082, #5089).
- Removed internal host names and paths from shipped defaults and examples. The OpenBao commit-signing helper now needs `BAO_CACERT` or the Git setting `aiwg.vault.cacert` (#5106, #5115).
- [Antigravity direct workers](docs/providers/antigravity-direct.md) now accept agy 1.6.5 in version checks and support Gemini Carbon and Helium effort suffixes (#5149). Coding defaults to Neon Medium. Argon remains available on supported 1.5.x versions only. Worker selection excludes Claude and Anthropic models. Live dispatch remains unqualified.
- After upgrading, requalify approvals for Claude, Codex, or Muse worker profiles that bind external audit controls (`audit.support: external`). The shared worker planning and policy modules included in those approvals changed.

### Fixed

- **Project skills with a bad header (#5017, #5142).** AIWG repairs unquoted names and descriptions when it can, keeping standalone comments and Windows line endings. Otherwise it names the file and explains the fix. It never guesses at tools or permissions.
- **Signed-role workers start and finish on a clean install (#5155).** The shell handoff now applies the role's limits, reaches the user service manager and returns the result. Workers no longer get blamed for files AIWG wrote or for unchanged edits that predate the run.
- Signed-role workers now serialize concurrent `PreToolUse` file checks so allowed and denied reads see a consistent ledger. Checks that time out still fail closed (#5166). The live Claude launch used sequential reads. Unit tests, cross-process tests and 190/190 concurrent race-harness trials verified serialization.
- **Clearer role refusals (#5020).** AIWG names the missing tool, path, category or approval. For a path, it says whether the role, the task brief or both left it out.
- A key presented in two formats can no longer count as two signers. A role's file paths cannot name another role (#5026).
- `aiwg effect keys init` now stops on a Linux keychain connection error. It could replace a key it could not read (#5042).
- An installed copy of AIWG works on hosts with Node but no npm. Operations that need npm stop before making changes (#5124).
- Gitea projects with more than 50 labels, milestones or open issues now see every page (#5025).
- Searches of your own index keep words such as "agent" and "skill". Read-only `index` and `ops` commands no longer add entries to the activity log (#5068, #5069).
- Repaired broken links in shipped skills, templates and documentation. CI now checks those links (#5111).

### Known limits

- Signing requires a supported Linux host and local storage. Windows and containers are unsupported. macOS signing has yet to be qualified. YubiKey qualification covers the tested device, host, Node version and kernel only.
- Existing OS keychain keys can be adopted for routine signing. AIWG still refuses new keychain entries.

## [2026.12.6] - 2026-12-13

An approvals release. Agent loops no longer bypass permission limits unless you say so, wider repository access needs a person, and older projects get a read-only plan for moving to the current permission model. It also fixes two skill deployment bugs reported by [@BreezBlox](https://github.com/BreezBlox).

### Added

- **Adoption plan for older permissions (#4995).** `aiwg config authorization adoption-plan` shows what a project has today and what needs approval to move to the current authorization model. It changes no files and grants nothing. It keeps every denial and review step, flags unclear or expired approvals, and gives the exact scope and digest of each proposal. Approval evidence is read only from files named with `--evidence-file`. Only an old `read` permission can become a proposal; other actions are listed for review. See [bounded project HITL authorization](docs/configuration/hitl-authorization.md#move-an-older-project-to-the-current-authorization-model).
- **Approval checks in ordinary Claude Code sessions (#4978).** With `authorization.hitl.sessionHook: true` and a redeploy, Claude Code prompts before pushes, merges, deletions and similar actions, and for other checked actions that have no matching approval. The hook can only ask, never allow. It is off by default, and other tools stay advisory.
- `delivery.ci_timing` (`before-merge` or `after-merge`) for projects that run CI only after merging (#4979).

### Changed

- **External agent loops run inside permission limits (#4977).** Codex and Factory loops always bypassed approvals, and `--dangerous` had no effect. Loops now bypass them only with `--dangerous`, and resuming such a loop needs the flag again. Nobody is there to answer a prompt, so a step beyond the limits is refused. Analysis steps never use the bypass. OpenCode, Pi and DeepSeek Harness use their own settings. See [external loop permissions](docs/ralph-external-permissions.md) for each tool.
- **`aiwg repo-access add` needs approval (#4980).** New repositories, extra actions, and changed paths or providers now ask a person, or need a signed grant where policy requires one. Without a terminal the command stops and changes nothing; `--yes` does not approve it. Narrowing and removing access still work without asking.
- **`aiwg-pr merge` waits for green CI (#4979).** With `require_ci_green`, which is on by default, missing, pending or failed checks stop the merge. If your project runs CI only after merging, set `delivery.ci_timing` to `after-merge`.
- **Agents may close the issues you asked them to finish (#4994).** With `delivery.auto_close_issues`, on by default, an agent closes a requested issue once the fix is merged and checked, and may reopen it if more work is needed. It reports any other issue and asks. With the setting off, it asks before every closure.
- **An install with only minor notes is `ready` (#4984).** It was reported as `degraded`. Scripts that look for `degraded` need updating. Notes are listed separately, as `advisories` in JSON.
- First-time setup asks its questions in plain language and detects the repository's default branch (#4984).

### Fixed

- **Skill descriptions (#4992, GitHub #473).** Deployed skills could show `>` as their description or gain extra backslashes around quotes, in Codex and several other tools. Thanks to [@BreezBlox](https://github.com/BreezBlox).
- **Old skill text after redeploying (#4993, GitHub #474).** On Windows, AIWG saved a temporary folder as the owner of a project skill and then refused updates from the real one. On any system, a renamed or copied project kept the old text and still reported success. If you edited a deployed copy by hand, it is kept and the deploy reports an error. The Windows fix was tested with simulated paths, not on a Windows machine. Thanks to [@BreezBlox](https://github.com/BreezBlox).
- **`@aiwg/cli` updates itself (#4986).** It could not, and reported success. Version 2026.12.5 and earlier need `npm install --global @aiwg/cli@latest` once.
- **Repository access could write a config AIWG refused to read (#4980)** when the project had no `workspace` block.
- **`aiwg writing proofread` and `plan`** name the check and the field that failed; `--json` lists them all (#4985).
- **Grok Build (#2577, GitHub #467).** Removing it also removes AIWG's unedited rules and agents. The live check now covers rules and agents.

### Known limits

- `aiwg steward permissions migrate --apply` still converts old permissions without asking for approval. Review the adoption plan first.
- A project skill whose header is not valid YAML, such as an unquoted description containing `: `, is not deployed, and AIWG does not say so. Quote the description.

## [2026.12.5] - 2026-12-13

A fix release. Updating AIWG from an earlier release works again in one step, and three controls that did less than they claimed now do what they say.

### Fixed

- **Updating from an earlier release (#4982).** `aiwg refresh` and `aiwg update` installed 2026.12.4 and then failed to re-deploy the project, with an error ending in `does not provide an export named`. The old process was mixing its own files with the new release's files. The newly installed release now finishes the whole update. This works in one step from 2026.10.6 and later. From 2026.10.5 and earlier, the update can still stop with an error after installing; run `aiwg refresh` a second time to finish.
- **Refresh no longer reports success after a failure (#4982).** If a framework fails to re-deploy, `aiwg refresh` prints `Refresh incomplete`, exits 1 and reports `refreshed-with-deployment-failure` in quiet mode.
- **Agent loops stop when the overseer says so (#4970).** The external loop announced "LOOP PAUSED" or "LOOP ABORTED" and kept running. It now stops before starting another agent and saves its state first. Continue a paused loop with `aiwg ralph-resume --loop-id <id>`. A pause does not override a task that finished on the same iteration.
- **Installer dry run (#4976).** `sh install.sh --dry-run` did a real install on systems where `sh` is not bash. The installer now refuses to run in any other shell, before it changes anything. Use `bash install.sh`.
- **Version check with two installations (#4976).** `aiwg --version` and `aiwg -version` accept their options while the recorded and running installations disagree.
- **Codex worker checks (#4868).** When the sandbox check fails, the message now includes the exit code, signal and redacted error text. A timeout is named as one and retried once.
- **Worker folder mismatch (#4869).** `aiwg models resolve` names the calling folder, the qualified folder and the requested folder, and says where to run the command.
- **Guided setup** asks for Node 24, the version AIWG requires, instead of Node 20.

### Changed

- If your policy requires approval for administrative changes, an update now stops after installing the package. The approval covered the previous release, so review and approve `aiwg refresh --skip-update` next (#4982).

### Added

- `tools/release/upgrade-smoke.mjs` checks, before a release, that published releases can update to it. The [release validation procedure](docs/contributing/release-validation-procedure.md) requires it (#4982).

## [2026.12.4] - 2026-12-12

A signed authorization release. Existing grants, worker launches and HITL policy gain tiers, signed roles and proofs that another agent can check. Ordinary access changes, administrative changes and emergency access now each have their own approval, and an agent can never approve its own request. The administrative and emergency tiers are off until a policy configures them. The release also fixes eight bugs from the full-repo test audit.

### Added

- **Authorization tiers (epic #4929):**
  - **Tiered grants.** Authorization grants now record a tier: `standard`, `administrative` or `break-glass`. Existing grants keep working unchanged and count as standard (#4930).
  - **Named signers.** Each new grant records the key that signed it and the delegation that allowed it. A delegation cannot grant more than its own scope. `aiwg config authorization principals`, `delegate` and `revoke-key` manage them. After a key compromise, grants signed inside the declared interval stop verifying (#4931).
  - **Administrative grants.** When a policy sets `tiers.administrative`, these actions need a human-confirmed grant bound to the exact reviewed change: applying config, editing rules, policy or delegations, `aiwg use`, refresh, upgrade, and hook installs. A grant works once unless the policy allows more. `--dry-run` shows the action to approve, `--grant ID` uses a grant, and `--authorize DIGEST` finds a matching one. Without that setting, these commands behave as before (#4933).
  - **`aiwg hooks install`** installs Git, provider and bridge hooks with the same preview and grant options (#4933).
  - **Break-glass access.** Emergency grants need a reason, a separate emergency key, a time limit (four hours by default) and notifications. Each use leaves a receipt. A signed review opens on expiry or revocation, and `aiwg status` and `aiwg doctor` warn until someone records an outcome (#4934).
  - **Proof bundles.** `aiwg config authorization export` writes one file that shows who allowed an action. `verify` checks it offline against a trust root you already hold. An offline check cannot see a revocation made after the export (#4935).
  - **Guide and threat model.** [Delegate work with tiered authorization](docs/guides/tiered-authorization.md) starts from prompts you give your agent. The [threat model](docs/security/tiered-authorization-threat-model.md) is a draft; independent security review is still pending (#4936).
- **Signed roles for workers (#4932):**
  - `aiwg roles compile` and `verify` turn existing OpsRole and WorkflowRole files into signed, assigned roles. An edited, expired, revoked or reassigned role stops the worker before it starts.
  - Codex, Claude Code and Muse workers run a role inside a private `bwrap` sandbox that starts empty and contains only named inputs. Tool decisions and audit records are made outside it. Every role has its own private network, and online roles use a proxy that refuses local and private addresses.
  - `aiwg doctor --probe-workers --qualify --qualify-role-hooks-live --cli <id> --yes` proves on your machine that the installed CLI honors a refusal. It calls a real model, so charges apply.
  - `npm run uat:authorization-live` runs the whole journey from a source checkout. It passed on 2026-12-12 with Codex 0.172.0, Claude Code 2.1.346 and Muse 1.4.28, using synthetic signing keys and a simulated operator (#4936).
- **Claude Code as a worker.** Claude can now be approved as a worker model. Claude Code has no command that lists models, so the live check above records the exact model that answered. Undated Claude model IDs are accepted from 4.6 on (#4932).

### Changed

- **Logseq and Obsidian storage** refuses to write or delete through a symlink, or a hard-linked file, even inside the graph or vault. Reading through a link that stays inside still works. Linked files no longer appear in listings (#4892, #4893).
- **Storage config** with a wrongly typed optional field now fails to load and names the field. It was silently accepted before (#4890).
- `aiwg runtime-info` writes the toolsmith catalog only with `--discover` (#4954).

### Fixed

- **Storage and datasets:** Logseq and Obsidian paths could reach outside the graph or vault through links (#4892, #4893). The dataset run ledger returned its own event objects, so a caller could change recorded history (#4889).
- **Providers:** DeepSeek Harness output split multi-byte characters across chunks (#4891). Factory settings edits broke files that contain comments; they now stay valid, and a file with no safe edit is left alone (#4895). Grok health checks read only the exit code and missed failing servers (#4896).
- **Mission Control bridge:** the status writer kept a lock entry for every session file it had written (#4894).
- **Issue safety check:** "Out of scope" sections and sentences saying a tool *refuses* something no longer count as requests for secrets (#4937).
- **Docs site:** published the voice and writing guides, which returned 404 (#4948), and the authorization guide's linked pages (#4958).
- **Dependencies:** updated `wrangler` and `@cloudflare/vite-plugin` in the Flue Cloudflare example, which clears a high-severity `ws` advisory, and `@vscode/vsce` in the VS Code extension. One moderate development-only advisory, in `glob` through `mocha`, has no patched release yet (#4776).
- **Coverage check:** the changed-code coverage check could report tested lines as untested when tests loaded one file in two ways. Each copy is now mapped to source lines separately (#4960, #4971).
- **Build and test:** deployment and default test shards are rebalanced from measured times, and the tag workflow has the same time limit as main CI (#4940, #4969). Test child processes keep the configured temp folder (#4951).

### Known limits

- Signed roles need Linux, a user systemd session and a working `bwrap`. Other hosts refuse to launch a role; workers without a role are unaffected.
- A role that denies network access also blocks the vendor's own model, so a real model cannot run under it.
- Codex reads files through its shell. The sandbox limits what it can reach, and file edits are checked one by one, but each read is not.
- A very long temp folder path makes a role launch refuse with `listen EINVAL`. Use a shorter `TMPDIR`.
- Passing on one machine does not approve another. Run the live check on each installation.

## [2026.12.3] - 2026-12-09

This release carries everything prepared for 2026.12.2, which was tagged but never published to npm: its publish stopped in pre-publish validation on a stale contract test. Install 2026.12.3; there is no 2026.12.2 package.

A voice and writing release, plus a large batch of fixes from the full-repo test audit. The voice and writing tools gain claim checks, batch and structure checks, writer-profile holdouts, evaluation tooling and channel packs. Voice stays opt-in, and publication controls do not change. The audit fixes cover the daemon, the effect and decision ledgers, framework migration, the research corpus tools and the integrity scan.

### Added

- **Voice and writing (epic #2292):**
  - **Claim ledgers.** `aiwg writing check --ledger <ledger.json> <copy.md>` checks that finished copy keeps each claim's numbers, versions, comparators and qualifiers, flags numbers missing from the ledger, and flags hedged claims written as definite. Findings are advisory; `--strict` opts into exit 2. Bounded voice revision now reports claim preservation next to support, so deleting content can't raise both (#4873).
  - **Batch sameness.** `aiwg writing --cross` reports shared openings, sentence skeletons and word overlap across a campaign, controlled for length. One line marked `<!-- voice:allow-repeat -->` is exempt per campaign; extra marked lines are reported. `--arcs` adds heuristic narrative-arc tags and flags a batch where one arc dominates (#4872).
  - **Structure warnings.** `aiwg writing --structure` flags deep nesting, long pieces with no headings or previewed points, paragraphs with no link to the previous one, and (low confidence) an answer that isn't in the opening. Warnings never change scores and can't be a fail-on target. There is no readability-formula score (#4875).
  - **Writer-profile holdouts and mapping.** Writer profiles can reserve sample groups by topic. Reserved samples never enter profile development, exemplar selection or evaluation, and relabeling them is refused. Stated and inferred preferences are stored separately with evidence links. `aiwg writer-profile compile --format voice-profile` exports the approved style to the numeric voice profile through a documented, versioned mapping that lists what doesn't carry over (#4871).
  - **Evaluation tooling.** `aiwg writing evaluate` reads study records and reports blind, length-matched pair preparation, author-clustered diversity, topic-leakage controls, and agreement, position and self-preference diagnostics. It is research tooling: reports never gate publication or certify authorship, and no human or model-family study has been run yet (#2302).
  - **Channel packs.** Article, social, email, engineering and conversation outputs share one fact brief. A support limitation appears once, beside the relevant action. Telegram and Discord keep the call to action inside the announcement. Length limits never silently drop a caveat. Voice presets and marketing templates no longer force signature phrases or rhetorical formulas. A coverage matrix lists every writing consumer with its supported path or fallback (#2301).
  - **Rollout and qualification tooling.** The voice-framework addon now documents copyable recipes for one request, a session and a project, plus inspection, exceptions, proofread-only mode and rollback. Every command in them was run against fixtures. A channel rollout matrix (18 consumers, 90 channel slices) records each slice as opt-in or limited; none is marked qualified yet. Evaluation records pin model, profile and template digests, and `aiwg writing evaluate` reports which slices go stale when one changes. An evidence index links every voice child issue to its code and tests. Voice stays opt-in, and nothing changes publication controls. Human evaluation, live-model cost and latency, and the five-channel pilot are still pending (#2304).

### Fixed

- **Voice schemas:** the writer-profile schema now compiles under strict JSON Schema validation, and the writer-profile, writer-to-voice mapping, channel rollout and evaluation freshness, snapshot and current-state schemas are registered in the schema catalog (#2304).
- **Daemon and server:**
  - Memory metadata (`name`, `description`) now gets the same forbidden-pattern check as memory content. An IPC line of `null` gets a JSON-RPC error instead of an unhandled rejection, and the provider watcher does no work after `stop()` (#4857, #4903).
  - `POST /api/submit` with a malformed JSON body now returns the server's error response instead of leaving the request hanging (#4866, #4900).
  - The sandbox transport builds its task manifest with js-yaml, so command arguments containing quotes or newlines can no longer break the manifest or inject keys. Stopping the REPL chat clears its queue, so queued messages no longer run after stop (#4860, #4898).
  - The executor registry now loads Ajv and ajv-formats through package resolution and rejects every message when its validators fail to load, instead of accepting all of them (#4854, #4877).
  - Executor mission events now apply only to missions owned by the authenticated sending executor. Events for another executor's mission are rejected and reported (#4858, #4878).
- **Ledger and audit integrity:**
  - Appending to an effect ledger now verifies the writer's segment head (record hash and signature) and refuses with an integrity error if it fails, instead of chaining a new signed record onto a tampered entry (#4870, #4902).
  - `prune()` on the operator-decision log rehashed every retained record without checking the existing chain, so an edited record was rehashed into a chain that verified again. It now verifies the chain first and refuses, naming the failing index and reason, before writing anything (#4852, #4861).
  - Fixes from the cohort 08 audit of the decision engine (#4845, #4848): invalid holdout date-times in issue triage are rejected instead of passing; the live ledger record stream opens files through the same private-file, no-symlink check as writes; qualification artifact paths resolve every parent with `realpath`, so a directory symlink cannot escape the artifact root; and the result-cache key keeps an own JSON `__proto__` key.
  - Authorization expiry: a malformed or empty `expires_at` was treated as "never expires" by the evaluator and grant listings. Every expiry comparison in the policy code now treats an unparseable timestamp as expired (#4788).
  - `lint:audit-signatures` now exits 2 when `npm audit signatures --json` returns output without `invalid` and `missing` arrays, instead of passing with nothing verified (#4859, #4879).
- **Artifacts and models:**
  - The view store now applies its name check to result and metadata paths as well as definitions, so `getResult`, `putResult` and `readMeta` refuse names such as `../../escaped` (#4867, #4901).
  - Index enrichment sidecars got collision-free, reversible IDs. Before, `src/a.ts` and `src__a.ts` shared one sidecar. Sidecar names are now `v2~` plus percent encoding. Old-style sidecars are ignored as cache misses; regenerate or drop them with `aiwg index enrich --reset` (#4851, #4856).
  - Model discovery redacts a provider error message before storing it in the discovery cache (#4853, #4876).
- **Framework migration, plugins and workspace:**
  - Migration now honors its conflict strategy. The default `skip` was reported but only applied when passed explicitly, so existing destinations were overwritten. `skip`, `overwrite` and `keep-newest` now apply to every resource, and migrated files keep their original timestamps. `PluginStatus.getSummary` now reports real disk usage (#4786).
  - `migrate()` created its lock before validating, then reported that lock as another migration. Validation now runs first and the lock is created exclusively, so another migration's lock is never overwritten, even with `--force` (#4847, #4849).
  - Migration rollback (`rollbackOnError`) restores the backup and removes only this migration's new copies, and error-severity problems now fail the result. The framework config cache key includes `includeLocal` and `respectMergeStrategy`, so a base load no longer masks a later `includeLocal: true` load. The framework isolator rejects traversal, absolute paths, backslashes and NUL, so `codex/../claude/...` is denied for codex (#4846, #4850).
  - The migration report listed every directory entry, including files such as `registry.json`, as installed frameworks. It now lists only framework directories (#4804).
  - The plugin registry now rejects an `install-date` that does not parse, as the ISO 8601 contract says (#4792).
  - A repo-access child path such as `..cache/file.ts` is no longer denied. Only `..` and `../` segments are rejected (#4847, #4849).
  - Claude refresh now removes the obsolete `.claude/commands/steward.md` wrapper and its manifest entry, so projects no longer define a `/steward` command next to Claude Code's built-in one. Operator edits and copy-mode files are kept, and a dry run reports the planned removal (GitHub #450, #4806).
  - Only the leading frontmatter of a `SKILL.md` establishes skill namespace ownership. A user skill whose body showed an example `namespace: aiwg` line was treated as AIWG-owned (#4780).
- **Research corpus tools:**
  - A new REF is never given an identifier already issued. The acquisition service reserved the next REF by scanning for files that its own naming scheme never produced, so every acquisition in a directory got REF-001. It now reserves the REF with an atomically created `REF-NNN` directory, names files `REF-NNN-<slug>.pdf`, and keeps reservations after a failed download. `exportReproducibilityPackage` returns the `.txt` summary it writes instead of a `.zip` path that did not exist (#4803).
  - A derived entity now keeps its acquisition source in lineage queries, and a recorded activity uses one ID instead of two (#4814).
  - Bibliography resolving reads whole natbib titles (wrapped titles, `v1.5`, inline math), complete brace groups and `\natexlab` years, and strips BibTeX case-protection braces, so `{M}3-Embedding` becomes `M3-Embedding` (#4796, #4799, #4802, #4808).
  - One REF vocabulary now serves the guide and the frontmatter lint. The lint rejected documented values (`placeholder`, `pending-acquisition`, `acquisition-deficit`, `dataset`, `software-repository`). The lint rule's `enum` list is now canonical, and a test checks the guide table against it (#4773, #4778).
  - **Integrity scan false positives:** `integrity-scan` flagged subject prose in research corpora. It no longer reads `AI-generated` or `LLM-generated` as a disclosure unless the document is disclosing about itself, and `ai-disclosure` no longer matches bare model names or attribution fields. It also ignores quoted refusal strings and cited titles, negated claims, placeholder terms used as table labels, Roman-numeral citation volumes and `TEMPLATE-*` files. Placeholders that are real (a `TBD` inside a fenced BibTeX block or a `> TBD` callout) still fire. Findings now carry the matched text, and `--details` and `--json` show which lines scored for a review-level REF (#4797, #4798, #4801, #4802, #4808, #4810, #4811, #4813, #4819, #4820).
- **Workers, rules and security tooling:**
  - The `/proc` marker scan in external Ralph recovery skips a process that exits mid-scan instead of reporting "readable Linux /proc process inventory" missing, which had refused a retry under load (#4825, #4829).
  - A worker that fails to spawn before output capture attaches no longer leaves capture waiting forever (#4779, #4782).
  - Codex output keeps multibyte characters that are split across stream chunks (#4816). `rule-probe` refuses an `--output` that is a symlink into the fixture project, and compares real paths for containment (#4817).
  - `security-report` reads "disclosure window is N days" embargoes. A stated 14-day window had fallen back to the 90-day default (#4823).
- **Mission inventory:** the `lint:mission-inventory` drift on main after #4877 and #4878 is resolved; two entries swapped places with unchanged classifications (#4897).
- **Testing tools:** `CorpusBuilder.validate()` and `export()` return `{ valid: false, errors }` for an item whose object ground truth is `null`, instead of throwing `TypeError` (#4865, #4899).

### Security

- Lock files and dependencies: minimatch moves to 11.0.10 in the root and VS Code extension lock files, which closes the low-severity advisory GHSA-3924-r96c-gp9w left open in 2026.12.1. The root and CLI package move from glob 14 to 15; AIWG imports only `glob()` and `globSync()`, and their options are unchanged. The VS Code extension stays on glob 13.0.7 because its mocha still requires glob 13 (#4840).
- Dependabot updates that cleared the 7-day release-age gate: ws 8.23.1 and terser 5.51.4 in the root and affected packages, cookie 0.18.3 in the Cockpit desktop `Cargo.lock`, cross-spawn 7.1.1 in both Flue examples, and minimatch 11.0.9 with glob 13.0.7 in the VS Code extension. Reviewed Socket capability entries cover the glob and ws versions that blocked the 2026.12.1 post-publish audit (#4775).

### Changed

- **Writing pattern guidance (#4874):** the static AI-tell lists are replaced by a dated frequency audit (reviewed 2026-12-08, next review 2027-03-08), and every retained item cites its evidence or is marked house style. Word-list hits are capped at advisory tiers in `aiwg writing --cross` and `ai-pattern-detection`. No punctuation-only rules remain, and the Python scanner's cut-tier word bans are removed.
- **Co-authored-by trailers:** the push helper and the CI commit-identity check rejected every `Co-authored-by` trailer, so a merged outside contribution could not credit its author. A trailer now passes when it is in `Name <email>` form and names no AI tool or bot, and one rule in `check-commit-identity.mjs` serves both checks. `Generated with` lines stay rejected, and author, committer and signing requirements are unchanged (#4807).

### Tests

- Sandbox transport contract test: it now parses the task manifest and checks the prompt by value. It still expected the hand-quoted YAML that the js-yaml manifest fix (#4898) replaced, which stopped the 2026.12.2 publish (#4926).
- Full-repo test audit, cohort 01 (#2318): 4 batches (3 to 6) replace tests that accepted recorded mutations of the code they test.
- Full-repo test audit, cohort 02 (#2319): 7 batches (3 to 9).
- Full-repo test audit, cohort 03 (#2320): 8 batches (3 to 10).
- Full-repo test audit, cohort 04 (#2321): 7 batches (3 to 9).
- Full-repo test audit, cohort 06 (#2323): 6 batches (3 to 8).
- Full-repo test audit, cohorts 05 and 08 (#2322, #2325): 35 pull requests, batches 41 to 74 plus a separate pass over the `security-engineering` tests, which closes the in-scope files outside `test/unit`. Batch 49 includes the cohort 05 reconciliation pass: every audit-05 executable test has a ledger disposition. The bugs these tests found are under Fixed.
- Doctor and models tests: the worker CLI fixture now writes its own offline fake npm and sets `AIWG_PACKAGE_MANAGER_EXECUTABLE`, so seven doctor and models test files no longer fail when vitest runs under a hardened Node with no npm beside it (#4774, #4784).

## [2026.12.1] - 2026-12-05

A fix release. Most fixes come from the full-repo test audit, which replaces tests that accepted wrong behaviour and fixes the production bugs those tests had hidden.

### Fixed

- **Cursor workers can be routed again.** Every `aiwg models resolve` route to a Cursor worker was blocked. The worker-context check required an `AGENTS.md` Cursor rule hook and a `.cursor/rules/RULES-INDEX.md` file, but a Cursor deploy writes neither (Cursor uses its native `.mdc` rules). The check now uses each provider's rule format and accepts Cursor's native `RULES-INDEX.mdc` bootstrap. A missing worker context is now reported as `OG_WORKER_CONTEXT_UNAVAILABLE`, with the workdir, the missing items and the fix command, instead of the generic "Invalid request or configuration reference" (#4767).
- **Setup and init prompts:**
  - Pressing Enter at the `aiwg setup` project prompts (primary, issue-tracker and CI remotes, default branch) now takes the default shown, instead of saving a blank value. Yes/no prompts take their default on an empty answer (#4764).
  - Guided setup kept explicit `false` delivery answers instead of dropping them (#4715).
  - `aiwg setup run` now stops when a prerequisite the manifest marks required is missing, as the manifest schema says (#4742).
- **`aiwg run <script>` passes its arguments through.** Arguments after the script name were dropped, although the usage text advertises them (#4732).
- **`aiwg use` runs no longer share state.** Deployment state was kept in a module-level variable, so two overlapping runs in one process could corrupt each other. Each run now has its own state (#4738).
- **External Ralph and worker runs:**
  - Memory promotion no longer deletes a learning whose store failed (#4716).
  - The JSONL worker final report rejects lone UTF-16 surrogates instead of silently replacing them (#4728).
  - An overflow stop no longer reports a unit as stopped when its state is unknown (#4745).
  - A synchronous `createLoop` rejected for capacity no longer leaves its loop directory behind (#4756).
- **Extensions:** the `.gitignore` self-heal now un-ignores bundle sources even under a blanket `.aiwg/` rule (#4760).
- **Decision engine:**
  - Load qualification accepts an `--output` path directly in the checkout's parent directory (#4751).
  - Every wait in egress live qualification is bounded. A stall fails with the name of the stalled step instead of hanging until the test limit (#4697, cause still under investigation).
- **Lint:** the signature gate failed open when `npm audit signatures` itself failed. It now fails (#4717).
- **Plugins:** the checked-in Codex SDLC bundle is regenerated, and `npm run lint:plugin-copies` now fails when it drifts from its sources (#4696).

### Security

- Lock files: cross-spawn moves to a fixed version in the root and both droid-bridge lock files, and minimatch, ws and glob move to fixed versions in the root lock file. All updates respect the 7-day release-age gate. A newer low-severity minimatch advisory (GHSA-3924-r96c-gp9w) stays open until its fixed version clears the gate. The accepted-risk review for Fortemi's nested zod 3 is renewed until 2027-02-04 (#4702).

### Changed

- `aiwg use --help` explains how `--copy` and `--copy-all` relate and where copied skills go (#4698).
- The SQLite storage reference benchmark evidence is refreshed (valid until 2027-03-04).

### Tests

- Full-repo test audit, cohorts 05, 07 and 08 (#2322, #2324, #2325): 37 batches replace tests that passed on recorded mutations of the code they test. Cohort 07 has reviewed every in-scope file; its closing proofs are still open.
- CI stability: load-sensitive timing tests (CCP-004 file locks, scoped recovery, startup correction, the breaker singleton) get isolation or loaded-host budgets, and the packaging install test keeps npm's request log when it times out (#4703, #4730, #4736).

## [2026.12.0] - 2026-12-03

### Added

- **Agentic graphs for missions and flows (opt-in).** Work can run as a dependency graph instead of one long loop:
  - Retries carry bounded attempt history, and correcting an upstream task marks only its descendants stale, so they re-run on resume. Both come from the optional `recoveryPolicy` (#4603).
  - An evaluate-then-grow policy lets a mission append its next tasks only after the evidence that shapes them exists, within a round limit and a task cap (#4607).
  - Flow steps can declare typed input and output contracts and allowed successors. The runtime validates each output and picks the next step; an undeclared transition or invalid output is an explicit failure (#4605).
  - A mission task or flow step can declare a bounded Ralph loop body. Exhaustion fails only that node (#4609).

  Plans without these fields behave as before. Guide: `docs/addons/aiwg-utils/choosing-orchestration.md` (#4616).
- **Claude Desktop is a declared surface of the `claude` provider.**
  - Surface detection and a capability overlay (#4657, #4667).
  - With Desktop detected or requested, a deploy writes a managed `.claude/launch.json` and four scheduled-task prompts. Schedule, folder, model and enabled state must be set in the Desktop UI (#4669).
  - Session labels, with typed "unsupported" results for cloud, SSH and WSL sessions (#4670).
  - Warnings when a project MCP server is shadowed by a same-named Desktop server, and a local MCPB launcher builder (#4663).
  - `claude-desktop.artifact` is a governed output destination (#4660).
- **`cicd-complete` pipelines:**
  - `CIPipeline` jobs support ordered steps, typed matrix strategies and environment binding (#4647).
  - Runtime pinning, timeouts, concurrency, step conditions, scoped env and failure evidence (#4659).
  - New install, build, source-verification, runner-diagnostics and evidence-trace capabilities (#4648).
  - Reviewed runtime bindings and an independent render repeatability check (#4666).
- **Direct workers:**
  - `aiwg ralph-external --prepare-worker-tree` sets up and qualifies a worker worktree in one step (#4632, #4641).
  - Briefs can declare `allowedPaths` and `forbiddenPaths`; changes outside them are recorded in the worker's final evidence (#4630).
  - Codex workers can use scoped cache roots, and qualification reports the prebuilt Nix route (#4622, #4627).
  - The activity log records worker tier, model, reported tokens and returned summary size. `aiwg cost-report --by-tier` and `aiwg metrics-tokens --orchestrator-context` read it offline (#4665).
- **Trusted verifier isolation** can use distro bubblewrap as well as systemd, chosen by a live probe. macOS and Windows fail closed with a reason (#4654).
- **Operations and security:** an extended read-only host audit and an agent-runner host planning flow (#4655), `aiwg-requires` and `aiwg-run-as` runbook script headers (#4640), and a dead-man transaction helper for host-hardening changes (#4639).
- `aiwg issue plan` and `aiwg issues create` warn when a Gitea issue title contains angle-bracket text, which Gitea strips (#4629).
- Guides for agent orchestration (#4658) and gate authoring (#4671).

### Changed

- **Model tiers:** 57 agents and skills moved to the tier their work needs: 47 from economy to standard, 9 from standard to economy and 1 from premium to standard. Expect higher cost on the raised ones. Other audited entries are unchanged (#2650).
- Claude cloud sessions, and Desktop sessions over SSH or WSL, now report "unsupported" in local session discovery. `--claude-environment local` overrides it (#4670).
- The packaged discovery index uses a compact v3 storage shape, 32.9% smaller on a frozen corpus. Older v2 files still load (#4649).
- The `agent-deployment` rule matches the enforced model policy: source files use tier aliases, and deployment compiles them to provider model IDs (#4646).
- Decision qualification gates and live preregistrations evaluate through GatePack, GateBinding and GateReport. Release records move to v3; v1 and v2 still verify (#4656).
- Sensitivity analysis has stricter authorization, budgets and errors (#4682).

### Fixed

- **`aiwg checkpoint create` works from the npm package again.** It failed with "Invalid checkpoint schema catalog" because it checked for files the package does not ship. The dataset boundary validator had the same fault. Both now load only the schemas they need (#4685).
- **`aiwg activity-log rotate` keeps every line.** It used to drop lines its parser did not recognize. Impossible calendar dates are rejected (#4674).
- Dataset ingest no longer commits a partial run when the adapter reports an error, such as a malformed JSONL line (#4673). `aiwg` composition examples honor the requested name without `--output` (#4672).
- Canonical memory confirmation requires the exact current preview. It compared only the operation ID (#4691).
- Concierge session logs omit recognized credential values in maintenance messages. Forms such as `--token VALUE` are still not recognized (#4684, #4693).
- Crashed quota and effect-ledger locks can be recovered (#4677). Decision job accounting validates every native batch answer reference (#4678). GraphPlaybook validation enforces the date-time format (#4679).
- Corpus snapshot comparison picks the latest snapshot before the requested date, never a later one (#4681).
- `tools/cli/deploy.mjs` no longer reads the `--provider` value as the framework (#4684), and agent supervisor shutdown clears its timers (#4692).
- User-scope Claude hooks no longer run twice in AIWG projects (#4631). `aiwg refresh` upgrades only loaders that match the previous template.
- Direct workers: a first launch no longer invalidates its own plan (#4621), a launch refused before spawning no longer blocks later attempts (#4628), launched trees can be removed (#4642), and an owned worker group is still signalled while a member exits (#4653).
- `aiwg sessions` commands resolve native IDs the way `sessions show` does, and Grok Bot display names with `--grokbot-root` (#4595, #4596).
- External Ralph no longer crashes on each successful iteration with semantic memory enabled (#4613).
- Rule deployment keeps project-local binding targets that are outside the staged sources (#4634).
- Discovery bounds partial single-word facet boosts by query coverage and matches whole words, so "design handoff for the checkout flow" ranks the UX studio above checkpoint artifacts in mixed and skill results; schema results no longer promote Checkpoint on "handoff" alone (#4598).
- CI: optional test backends install from the committed lock with the release-age gate (#4650), deployment shards are balanced by measured durations (#4597), and several timing-dependent tests are deterministic (#4606, #4643, #4652, #4668).

### Research and testing

- The preregistered corpus-snapshot topology study ended in a no-go: all arms scored 15 of 15 and the differences were zero (#4617). The flow topology study could not run (#4608). The D17 rendering ablation is a draft with no data collected (#4664).
- A census of every test file, with a lint that fails on unresolved ownership (#4662), and the first audit rounds, which corrected tests that accepted wrong behavior (#4676, #4683, #4687, #4690, #4695).

## [2026.11.11] - 2026-11-29

### Added

- **New opt-in `ux-complete` framework for UI and UX work.** Run `aiwg use ux` (alias for `ux-complete`), then ask "redesign this settings screen" or "review this page's UX". The UX studio sizes the work as quick, standard or full and runs stages 0–7. It stops at three human gates (scope, direction and handoff), and silence never counts as approval.
  - It runs on AIWG's own default skills on every provider. Intent and Anthropic's Design plugin can serve as optional providers, and their CC0 and Apache-2.0 methods are adapted into the defaults with attribution in the framework `NOTICE`. `frontend-design` is call-only.
  - Live verification runs through the existing `browser-control` addon. It covers 375/768/1280 screenshots, keyboard paths, project-installed axe-core WCAG 2.2 AA scans, console errors and reduced motion. Missing evidence leaves the run incomplete.
  - Stage templates and a deterministic handoff index refuse to mark a run complete while gaps or unanswered gates remain.
  - With sdlc-complete installed, the dual-track flow, UX Lead, Product Designer and intake flows offer the UX studio. Each framework still works alone.

  Guide: `docs/frameworks/ux-complete/user-guide.md` (#4530–#4537, #4576).
- **Optional enterprise delivery constraints for `cicd-complete`.** A `ConstraintProfile` records capacity rules (spot-first, scale-to-zero), pipeline-shape rules (fast PR verdicts, qualify-then-promote) and red-main recovery rules (main-green gate, bisect-revert), each with its own enforcement level. `ci-assess`, `ci-pipeline-audit` and `ci-architect` apply or extend a profile, and the architect adopts constraints only after you approve them. Projects without a profile are unchanged (#4524–#4529).
- **Decision-level authorization checks.** `aiwg effect` can now reconcile authorization receipts against the effect ledger in both directions. A granted action that never produced its effect is reported as pending or missing, and a denied action whose effect happened anyway is a violation, even when it was later compensated. Decisions without a denial record are reported as "not recorded" rather than assumed respected (#4582).
- **Failure-mode labels for multi-agent runs.** A versioned vocabulary of MAST's 14 failure modes (NeurIPS 2025) ships in aiwg-utils. Mission ledger failures and worker retry evidence accept optional labels backed by evidence, and `self-debug` labels system-level failures only when it can cite evidence. Labels are advisory; the calibration guide explains how to measure a judge against human labels (#4581).
- **Selective mission recovery.** Mission tasks can declare `dependsOn`. A failed task then blocks only its descendants: independent tasks finish, completed results are kept, and resume restarts exactly what was blocked. Missions without declarations produce byte-identical ledgers (#4558).
- **Evaluation:** a per-criterion test of whether an evaluator can stand in for human panels (paired item and panel bootstrap with predeclared tolerance) (#4557), and review receipts that record a digest of the full evidence packet each reviewer saw. Panels with mismatched packets are excluded from agreement statistics (#4559).
- `aiwg models quota clear` recovers a worker manually, scoped exactly and with a preview. A successful probe, qualification or captured launch now clears a stale quota-exhausted record by itself (#4556).

### Changed

- **Claude Code's built-in `/steward` gets AIWG's policy by default.** PR Steward guidance is now on unless `delivery.pr_steward_guidance` is `false`, and `steward-quickref` is renamed `aiwg-steward-quickref` (the old name remains an alias) (#4542).
- Doctor's Claude skill-budget check now compares tokens with tokens. The default kernel deploy measures about 1,573 of Claude's default 2,000-token listing budget. Remediation names only bundles you installed, never `aiwg use all` (#4539).
- Discovery credits repeated trigger evidence once, so requests like "prepare a design handoff for the checkout flow" rank the UX studio above Checkpoint (#4546).

### Fixed

- `aiwg issues` rejects unknown flags such as `--dry-run` with a usage error (exit 2) before writing anything to the tracker or local store. Previously the flag was ignored and the write happened (#4540).
- `aiwg doctor` no longer truncates its report when output is piped and checks fail; it previously exited before queued output was written (#4570).
- Every Devin `aiwg use` repeated 43 addon deployments that its root collector had already done; the redundant pass is gone (#4564).
- Parallel line-memory writers no longer lose facts; stale lock owners are fenced by generation (#4493).
- Packaged Claude plugins no longer contain `@$AIWG_ROOT/${CLAUDE_PLUGIN_ROOT}/…` self-references that resolved nowhere (313 references) (#4573).
- `ux-live-verify` keyboard evidence names controls by their labels, and each key flow starts from the document root (#4576).
- `aiwg refresh` works after `aiwg use cicd-complete` (framework ids normalized) (#4523), and reports retained provider copies with a working remediation (#4538).
- Docs images are excluded from the npm package (#4561); the package file budget is 9,700 (#4552).
- CI: the Fortemi consumer pin moves to a revision whose test database builds (#4522); intermittent fleet-conductor and doctor-listing tests are deterministic (#4563, #4570).

## [2026.11.10] - 2026-11-28

### Added

- **New opt-in `cicd-complete` framework for designing and maintaining CI/CD pipelines.** Run `aiwg use cicd-complete`, then ask "design a ci pipeline". It brings lifecycle content (phase guides, intake, templates, gate checklists), a vendor-neutral CI capability library with gate packs, five agents and twelve skills, and governed `CIPipeline` / `CIEnvironment` schemas that provider extensions can extend. First-wave provider extensions render pipelines for Gitea Actions and GitHub Actions. Guide: `docs/frameworks/cicd-complete/` (overview, quickstart, CI schema contracts) (#4421, #4441, #4442, #4458, #4486, #4449).
- **Feature-flag planning in the SDLC framework (optional, vendor-neutral).** sdlc-complete already listed feature flags as checklist items. It now suggests flags only when the work warrants them: a new `feature-flag-fit` rule recommends, offers, or stays silent at intake, architecture, iteration planning and deployment strategy, and names cases where a flag is the wrong tool (secrets, static config, very small changes). Declines are recorded and not raised again. Ask "should this be behind a flag?" or "plan feature flags" to run the new `feature-flag-plan` skill. The existing feature-toggle card now carries the flag's kind, value type, owner, default value, rollout and rollback plan, test set (current state, upcoming state, default path), a removal task, and an optional review-by date. The intake form gains a Release & Rollout section, and the solution profile records `feature_flags.provider` and `policy` so provider addons and CI/CD pipelines can plug in. Implementer, architecture, test, release, ops-readiness and retrospective guidance cover flags end to end, with sources cited in the guide `docs/frameworks/sdlc-complete/feature-flags.md` (#4431, #4432, #4433, #4434, #4435, #4503).
- **New opt-in `launchdarkly` addon.** Run `aiwg use launchdarkly`, then ask "set up LaunchDarkly":
  - The `launchdarkly-concierge` guides you from account setup through connecting LaunchDarkly's hosted MCP server (or the local server for EU and federal accounts) to a first flag evaluated in your app.
  - It checks which kind of key you have before use, and never repeats key values from tool output, a gap the live test account showed was real.
  - For day-to-day work, ask in plain language ("create a LaunchDarkly flag", "roll out a LaunchDarkly flag to 10 percent", "set up a LaunchDarkly experiment", "clean up stale LaunchDarkly flags"). Skills cover SDK integration and testing, targeting and segments, progressive and guarded rollouts, migration flags, approvals, experiments, AgentControl, flag-debt audits, code references, Terraform and Relay Proxy.
  - Every production change pauses for your approval with the exact change shown.
  - Experiment and AgentControl skills warn first about LaunchDarkly behaviour seen in testing: experiments can't be deleted and pin their flag and metric; new agent configs serve in production.
  - A read-only governance auditor reports on roles, ownership and flag debt.

  Guide: `docs/addons/launchdarkly/user-guide.md` (#4436–#4440, #4495, #4510, #4511).
- **LaunchDarkly implementations of the CI/CD flag checks.** The five vendor-neutral cicd-complete capabilities (`flag-check`, `flag-states-test`, `progressive-rollout`, `flag-coderefs-scan`, `flag-cleanup-handoff`) resolve to the launchdarkly addon when `feature_flags.provider` is `launchdarkly`:
  - Guarded rollouts are capped at 50% per stage.
  - Flags linked to an experiment are refused, and so are migration flags for guarded rollouts.
  - Long guarded rollouts hand off to LaunchDarkly's own monitoring with a rollout reference.
  - Cleanup reports flags that can only be archived (#4424, #4439, #4440, #4510).
- **Opt-in PR Steward guidance for Claude Code.** Claude Code's built-in `/steward` reads `.claude/skills/steward/SKILL.md` as a project's PR instructions. With `delivery.pr_steward_guidance: true`, AIWG writes that file from the repository's delivery policy (committer and signing, force push, delivery mode, declared checks, protected paths). An operator's own file is never overwritten, and turning the option off removes only the managed file (#4403).
- **Right-sized worker selection.** `defaults.workerSelection` gains an optional `strategy` (`cost-effective`, `balanced`, `quality`) and a named automatic-tier ceiling. A project can narrow a user ceiling but never silently widen it, and with neither set, resolution is unchanged (#4407). Delegate-by-default becomes the rule baseline with an always-emitted delegation rubric (#4469); mission, MC, flow, Ralph and team workers route through the same tier policy (#4468); legacy router defaults resolve through `workerSelection` (#4472).
- **Issue commands:** repeatable `--label` and `--milestone` with verified issue edits (#4484), and `--template` for `aiwg issue plan|new` and `aiwg issues create` (#4517).
- Session import reads Grok Build native file text, cancellation, resume and fork (#4409), and compressed Codex rollouts, with scoped Claude discovery (#4398).
- Worker qualification checks structured-artifact acceptance against field evidence (#4404).
- Discovery research: experimental offline graph retrieval (#4391) with an offline evaluation and budget (#4456); selective Jev routing now auto-disables on a breach, with a preregistered study contract (#4467).
- Evaluation tooling: offline H1/H2 composition pilot (#4396), skill-metadata retention pilot and report (#4395, #4462), criterion-level rubric calibration on frozen pilot outputs (#4405), blinded judge-vote collection with CLI judges (#4415, #4444), and calibration authority with a frozen split and an insufficient-evidence verdict (#4455).

### Changed

- **Devin uses its native paths.** `aiwg use --provider devin` writes Devin Desktop's own `.devin/` locations; `windsurf` stays an alias, and older `.windsurf/` installs are migrated (#4448).
- **Antigravity:** project MCP servers are written as a native plugin (`.agents/plugins/aiwg/plugin.json` and `mcp_config.json`) with the canonical `url` key, and an existing flat `.agents/mcp_config.json` is carried over and kept unchanged with a warning (#4507). Antigravity now gets the discovery-first startup and a native `PreInvocation` prompt hook in `.agents/hooks.json` (#4506). Its provider contract, reload policy, firewall rule paths and tool map match agy 1.5.17 (#4507).
- **An explicit "no tools" request is respected.** When your turn explicitly says "without running any tools", "don't run anything" or "answer from what you already have", the skill-discovery rule, startup text and prompt hook let the agent answer from loaded context and say in one line that it skipped discovery. Asking whether a capability exists still requires discovery (#4519).
- **Claude Code built-in names:** AIWG's steward skill deploys to Claude as `aiwg-steward-routing` (`steward` remains a discover/show alias), and the `steward` and `babysit` folders are reserved for Claude's PR Steward (#4384). `schedule` and `run` deploy as `aiwg-schedule` and `aiwg-run`, and a catalog check compares AIWG names with Claude Code's built-ins (#4445).
- aiwg-dev devkit creation skills alias the canonical utilities (#4491), and `aiwg use dev` is no longer misrouted (#4414).
- Jev decision offload keeps its 0.8 confidence threshold, with a documented caveat that confidence may not transfer to reworded questions (#4401, #4463).

### Fixed

- The issue policy no longer requires authorization for text that only describes env vars or names context files such as `AGENTS.md`; real requests to print secrets or read, paste or overwrite those files stay gated (#4513, #4518). `aiwg issues comment` and `create` now enforce the policy plan with `--authorize-policy`, like `aiwg issue new` (#4513), and stop warning about bug-report sections on feature requests and comments (#4517).
- Doctor no longer flags every Antigravity skill for flagship inheritance (#4505), honors the flagship allowlist for model wrappers (#4452), and audits deployed delegation flagship inheritance (#4389).
- Cursor workers can read the desktop login, and qualification fails clearly when they can't (#4446); incomplete Cursor qualification is reported accurately (#4388).
- Worker routing skips an account that hit its usage limit (#4400), records Muse runtime evidence and explains unaccepted models (#4411), and explains refused delivery checks that embed their arguments (#4410). Ralph launches providers that have no tier catalog (#4490).
- Environment drift after qualification is reported precisely, ignoring the D-Bus guid (#4466); model refresh JSON is bounded (#4399).
- Grok Build native capabilities bind to captured contracts (#4406); Codex adopts settled legacy prompts (#4393); discovery shadow runs keep failure receipts and served models (#4392).
- Packaging: raw report JSON stays out of the package and the corpus digest, and the index budget is raised (#4461, #4464, #4488). New docs pages are registered and `docs:collect --check` guards the composition pilot section (#4412, #4489).

### Security

- Dev-only vite moves to 8.3.8 for GHSA-p4f5-76q4-ffq7 (not in published tarballs) (#4379).

### Testing and CI

- Each test file gets its own HOME, so user-scope deploys stop contending for one lock (#4377); quarantine and doctor-fixture isolation (#4385, #4387).
- The OMP conformance workflow builds the CLI before the native MCP gate, and its team runs have an explicit tier (#4470, #4485); the T-OG-13 pack includes the routing test (#4471).
- Release-slow expectations cover native Devin paths and 27 kernel skills (#4504); corpus and discovery snapshots count cicd-complete and launchdarkly (#4457, #4497); Antigravity MCP and UAT coverage (#4508, #4509); Grok CI tree checks no longer spawn ripgrep (#4492).
- Memory-update controls research notes (#4397, #4451).

## [2026.11.9] - 2026-11-22

### Changed

- **`aiwg use` now indexes by default.** Deploying a framework or addon registers its skills, agents and commands for `aiwg discover` / `aiwg show` instead of copying them into provider folders. Use `aiwg use <bundle> --copy` (or `--copy-all`) when you want provider copies; existing copies are kept until you review `aiwg remove <bundle> --dry-run`. `aiwg new` accepts the same `--copy` / `--copy-all` flags. Bundled extension safety rules (net, sys, sec, it, dev, stream) are still delivered for index-only deployments, and provider trust/acceptance next steps stay the last line of `aiwg use` output (#4279, #4343, #4340).
- **Windsurf is now presented as Devin.** User-facing names, help, docs and status say Devin / Devin Desktop and `devin` is the canonical provider id. `--provider windsurf` remains a deprecated alias that deploys the same files, pre-buyout Windsurf installs are still detected, and AIWG keeps writing the `.windsurf/` paths Devin Desktop 3.14 still imports (rules, skills, `~/.codeium/windsurf/mcp_config.json`) (#4347). Native `.devin/` output is planned (#4359).
- Grok Build follows the index-only default: `--copy` / `--copy-all` compile AIWG agents into `.grok/agents`, model-worker wrappers carry no `model:` (Grok selects models with `-m`), and the direct worker profile is pinned to Grok Build 1.0.77 (#2577).
- Writing-quality and voice-framework guidance shares tiered structural examples and fixes, campaign reuse rules and a substance requirement for articles and how-tos. It removes manufactured casualness and fragment advice, links the existing dated lexical catalogue with quarterly review, and states punctuation, passive-voice and authorship limits (#4141, #4137).

### Added

- Writing review can confirm semantic structural patterns (mirrored predicates without listed antonyms, colon reveals, three-fragment runs) through the existing decision engine. The rule-based scanners propose candidates; with decision ask enabled, one bounded yes/no judgment per candidate turns confident answers into findings labelled model-assisted with their confidence. With decision ask off, output is unchanged (#4137).
- Grok Build qualification: Linux and simulated Windows PowerShell/WSL lifecycle tests (install, update, deploy, verify, refresh, uninstall), safe cross-platform home resolution, ACP contract tests replaying a live `grok agent stdio` capture, worktree ownership metadata, secret-gated live smoke tooling, and a credential-free Gitea workflow that enforces the stable-promotion contract and checks upstream drift weekly. Real Windows/WSL hosts and authenticated live qualification remain deferred (#2577, #2580).
- The Grok Build session importer rejects symlink-escaping `GROK_HOME` roots and fails closed on unknown CLI output (#2578).
- DeepSeek Harness workers can use an opt-in OpenRouter route through the bundled `dsh-llm-pi-ai` plugin; only the `OPENROUTER_API_KEY` variable name is allowlisted (#4313).
- A Nix development shell (`flake.nix`) for running builds and tests (#4298).
- Marketplace search covers public sources with an explicit refresh and a coverage report (#4308).

### Fixed

- `aiwg index query --fulltext` on the default Fortemi Core backend no longer skips files larger than 256 KiB; sync stores full source bodies and reports size omissions. Run `aiwg index sync` to pick up large files in existing indexes (#4352).
- Cursor workers stay usable after cursor-agent self-updates: builds from 2026.11.13 onward are supported, newer-than-tested builds warn with the re-smoke command, older builds still block (#4306).
- The Antigravity worker profile works with agy 1.5.10+: effort maps onto agy's effort-suffixed Gemini 4 model ids and stdin uses the structured message envelope (#4348).
- The Factory worker profile recognizes droid 1.0.0's `completion` terminal event (#4362).
- DeepSeek Harness worker patches always activate a matching permission preset (#4313).
- On Windows, doctor's discovery self-probes and the refresh health check work when Node is installed under a path with spaces such as `C:\Program Files\nodejs` (GitHub #437).
- `aiwg status` and its probe agree on deployment health, include a staleness check against the running version, stop counting `.aiwg-manifest.json` as an artifact, and list every configured provider including muse (#4316, #4317, #4318, #4319).
- `aiwg refresh` restamps current managed agents and commands to the running version (#4320).
- The duplicate prompt-hook warning fires only for a global loader that does not defer, and only for Claude (#4324, #4315).
- Doctor counts only the Claude skills that are listed, and muse can clear its flagship-inheritance warning (#4314, #4325).
- Discovery ranks a skill first when the request names it, including long, typo-filled requests and project-local skills (#4321, #4301).
- The steward agent reads the active provider from `runtime-info`, and `aiwg issues --help` prints real help (#4322, #4323).
- `aiwg new` is safe to probe, and config and workspace-context help is documented (#4278).
- Doctor scopes blocking group diagnostics to the CLI passed with `--cli` (#4296); repository access reads itops workspace specs (#4303); release notes that name context files are treated as descriptive by the security scanner (#4299).

### Security

- hono and @hono/node-server bumped to clear Dependabot alerts; the unpatched picomatch ReDoS is accepted with an expiring baseline entry (#4294, #4292).

### Testing and CI

- Test isolation fixes so results do not depend on host load: workspace-command fixtures out of the source tree, Cursor probe records and `aiwg new` copy-flag temp files out of the temp root, and offload snapshot tests no longer race the intentional recording deadline (#4346, #4361, #4344, #4247).
- New Gitea workflow `grok-build-qualification.yml` (free; no secrets or paid calls).

## [2026.11.8] - 2026-11-17

### Added

- Cursor Agent is a qualified direct worker alongside Codex and Muse. Worker qualification runs `cursor-agent --list-models` through the bounded runner, approves only exact listed models (never `auto`), and `aiwg models refresh` caches the result. Context limits come from trusted sources only: a display name with a standalone `1M` token, or an operator-declared `parallelism.clis.<cli>.modelLimits` entry in the governed config schema, which overrides the name; with neither, resolution refuses and names the key to set. Cursor's bundled direct-shell renderer is trusted like Codex's under a strict exact-argv check (native sandbox, never-approval, exact model, absolute workspace). A live AIWG worker hand-off on CLI 2026.11.13 wrote its artifact and a strict workerClaims final at the declared path (#2903, #3005, PR #4254, PR #4255, PR #4256).

- `aiwg use all --provider cursor` installs the prompt-discovery hook in `.cursor/hooks.json` under `beforeSubmitPrompt`, answering with `continue` and `additional_context` kept under 600 characters; operator hooks are preserved and `aiwg refresh` reports missing registrations and missing, stale or edited scripts. Headless `cursor-agent -p` (CLI 2026.11.13) does not run project hooks, so headless runs rely on the deployed rules, which still put discovery first (#4251, PR #4275).

### Changed

- Generated bootstrap guidance (the agents bridge, the workspace context header, the rules index and Codex/Muse rule hooks) tells harnesses to run `aiwg discover` as the first information-gathering call on every new directive, before the project and framework context, and states that this order does not change policy precedence. It also says never to open `.agents/skills/**` or `agentic/code/**` for AIWG lookup, including a discovered skill's mirror file or a template, and to use `aiwg show` and its drill-ins instead. In a live check from a fresh deploy, Codex, Muse and Antigravity each started with `aiwg discover` and loaded skills through `aiwg show` (#4234, #4235, PR #4273).

- Cursor's catalog roles use the models the 2026.11.13 CLI lists (reasoning `claude-opus-5-thinking-high`, coding `gpt-5.3-codex-high`, efficiency `composer-2.5`), rendered as `--model <id>`; the bracketed effort form is no longer emitted (#2903, PR #4254, PR #4265, PR #4286).

- On the outbound maintainer-comment surface, threat assessment treats a sentence that names a context or workflow file as descriptive unless it requests an action on that file, so ordinary bug reports about those files are no longer held for authorization. Inbound issue text is assessed as before (#4253, PR #4277).

### Fixed

- A global Claude deploy no longer injects the discovery context twice per prompt: the user-scope prompt-discovery loader steps aside when the current project registers its own, whichever was installed first, and `aiwg workspace-context doctor` reports `duplicate-prompt-hook` (#4257, PR #4267).

- `aiwg refresh` rewrites existing AIWG-managed relative user hooks (Claude and Muse) left by installs before #4037 to anchored commands, with a backup. It refuses to touch an operator-edited script and reports that as a warning without aborting the refresh (#4258, PR #4267).

- The workspace-context walk prunes nested `.aiwg/.index`, fixture and template trees, so multi-repo workspaces no longer exhaust its directory budget and hide findings; when it stops early it names the limit, the folder and the busiest subtree (#4259, PR #4266).

- Duplicate-directive warnings ignore Markdown structure and canonical bridge lines and only compare sources that share a load scope, so independent sibling repositories no longer trigger them (#4263, PR #4266).

- `aiwg doctor --probe-workers` reports worker groups missing from `models.json` role guidance (blocking) and declared CLIs no group uses, each with the exact edit, and `aiwg models resolve` names the key to add. A qualification invalidated by a config change is reported with the requalify command instead of being skipped silently, and `aiwg config set parallelism.*` prints that command when routing or qualification inputs change (#4261, #4262, PR #4268).

- OpenClaw project deploys place the AIWG agents bridge and steward identity at the project root on first and repeat deploys, where `openclaw agent exec --cwd` looks for startup context; the default-workspace copies remain and a global deploy adds nothing directly to the home folder. A live OpenClaw 2026.11.4 run on an upgraded project loaded both and called `aiwg discover` first (#4264, PR #4270).

- The Codex hook-trust note on a trusted project is shown once per digest of the hook registration and script, returns when either changes, and reports the installed Codex version instead of a fixed one, read by a `codex --version` probe that runs with a cleared environment; untrusted projects keep the warning on every run (#4260, PR #4271, PR #4290).

- Writing scanners report conditional defect reveals, consequence/repair/moral fragment runs, moral endings that quote a scenario name, and short "it doesn't anymore" corrections across the Python scanner, validation and contextual diagnostics, with code, quoted text, lists and definitions protected. Corpus recall rises from 46/56 to 47/56 per surface with zero findings on negative files (#4138, PR #4288).

- The 2026.11.7 announcement describes the template lookup accurately: existing templates are now findable through discovery (PR #4250).

## [2026.11.7] - 2026-11-16

### Added

- Default output templates declare an `outputKind` and short aliases, so template-filtered discovery ranks the matching kind first, including queries ending in “template”; unfiltered discovery retains exact-name priority. Eight new templates cover commit messages, CI failure and flaky-test reports, agent handoffs, stakeholder status reports, security findings, code-review findings, experiment amendments and gate audit records. Producing skills name their templates, manifests list them, and coverage checks protect first-place defaults for common outputs including PR descriptions and worker briefs (#4134, PR #4232).

- Qualified dataset service bindings let `aiwg dataset` select registered source adapters and execution backends through `--binding` using the versioned v1 contract. Registration checks backend identity, version, package digest, capability offers and qualification; selection requires exact negotiated capabilities, refuses missing preservation or graph/membership support before execution without local-record fallback, and binds checkpoint receipts to before/after checkpoints. Bindings use preloaded trusted instances and never import code from dataset input; the built-in route remains the default (#3816, PR #4223).

- Annotated writing-quality corpus fixtures cover machine-sounding structural patterns and legitimate headers, front matter, code, inventories, alt text, list colons, corrections and precise passives. Regression checks reject new misses, false positives and obsolete known-gap entries, so the documented gap baseline can only shrink (#4142, PR #4224).

- Cross-sentence writing checks detect moral or lesson endings, colon reveals, fragment runs, mirrored sentences, repeated phrases and sentences, and shared sentence skeletons across the Python scanner, validation and contextual diagnostics. Campaign review through `--cross` compares repetition across up to 200 documents with indexed comparisons; structural detectors skip ordinary lists, definitions, citations and code. Combined recall reaches 46/56 annotated patterns on the #4142 corpus fixtures, with remaining gaps documented; this measures fixture recall, not real-world precision. The added structural checks produce no findings on the 140 repository documents checked outside that corpus (#4140, #4138, PR #4245).

- Release tag cuts require five package packing runs from clean HEAD snapshots, with separate HOME and npm caches, before signing keys are touched. Per-file SHA-256 comparisons require at least 95% identical files across all five runs for each of the four published packages and overall; reports also compare tarball digests and record runs, commit, tool versions and differing-file classifications under the release evidence directory. The tag route requires a clean tree before its slow lane; replay children use bounded timeouts (#3820, PR #4220, PR #4229).

### Changed

- `aiwg update` shares one immutable provider-input snapshot per corpus across redeploy passes, eliminating repeated corpus copies while retaining per-pass output/config staging and drift checks with byte-identical deployment output. Cleanup preserves the original deployment error; disposal failure after otherwise successful passes prints the framework summary, warns and exits 1, and snapshot/prepare events correlate status and resolved source (#4132, PR #4225).

- Dry-run provider previews read live inputs without creating or pooling corpus snapshots, while still staging outputs to compute the exact plan and writing no deployment changes. Real deployments retain immutable snapshots and drift checks (#4237, PR #4244).

- Conductor guidance names `aiwg doctor --resources` for local host checks and reserves SSH for work on another machine. It requires retries for recoverable refusals within `max_attempts`, typed stops only for real blockers, content checks for every done criterion, event records after actions and final-output files under `.handoff/`; conductors must never write launcher or worker records (#4206, #4207, PR #4209).

- The CI Test job uses the repository-private `aiwg-ci` runner label to avoid the slower shared build01 runner and its timeouts (#4129, PR #4218).

- Writing-quality work #4141/#4137 moves to 2026.11.8; remaining corpus gaps stay documented under #4138.

### Fixed

- Rendered shell worker handoffs carry the exact final-output path and strict workerClaims wrapper on stdin, prompt-file, brief-JSON and adapter-frame routes. A reserved contract-bearing prompt is staged beside the final output and its bytes are rechecked; closed-stdin prompt-file bindings verify the brief digest before reservation, and briefs stay off argv. Artifact-only profiles that require workspace materialization refuse raw shell rendering with a typed error naming the launcher and MCP `worker-invoke` alternatives (#4133, PR #4222).

- Refusals for pre-created worker run directories tell the conductor to supply a nonexistent path so the launcher can create a private directory with mode 0700 (PR #4202).

- Worker publication requests with missing or unknown keys report `PUBLICATION_INVALID` with a remedy for each key; malformed typed stops retain `TYPED_STOP_INVALID`, selected by the request discriminator (#4203, PR #4212).

- Content-check guards reject known-empty grep/rg patterns, `python -m json.tool`, `jq .`/`jq empty`, Node syntax checks, bare existence probes and `wc` without a comparison. Real assertions remain accepted; the guard rejects known-empty forms without certifying content, and the conductor probe now checks delivered bytes (#4204, PR #4212).

- Typed-stop publication refuses with `TYPED_STOP_LAUNCH_MISMATCH` after the MCP session has recorded any worker launch, and directs the conductor to retry the worker or publish a verified artifact (#4205, PR #4212).

- Model configuration merges shipped defaults, user settings and project settings, preserving pinned Claude tiers when a project `models.json` sets only part of the configuration. Invalid null/array/scalar replacements for shipped objects warn with the key and source file; Windsurf uses the shared loader. Doctor hints derive from resolved tiers, hardcoded fallbacks derive from the shipped catalog, Ralph defaults derive the coding pin, and Factory defaults have drift coverage (#4186, #4187, PR #4219).

- Invalid sibling project-local bundles produce warnings without preventing valid bundles from contributing quickrefs or refreshing discovery after deployment (#4191, PR #4211).

- Bundle enum-validation errors show the received and allowed values through a shared safe formatter used by use, list, quickref and doctor; the manifest reference lists allowed platform values (#4192, PR #4211).

- Writing scanners mask non-prose headers, front matter and code and avoid flagging annotated inventories and precise passives. Local contrast/antithesis, negate-then-assert, rather-than, labelled significance, lexical clusters, throat-clearing, engagement bait and rhetorical-triad detectors run on all three surfaces, limit grounding suppression to numbers or reasons within the comparison, and use length-independent scores. This stage raises recall from 0/56 to 30/56 annotated #4142 fixture patterns with no findings on corpus negatives, before the structural checks above (#4139, #4138, PR #4233).

- Regenerated Codex SDLC plugin copies include current canonical skills and output-template references (#4232, PR #4236).

- The installed `@aiwg/cli` package ships the dated writing-pattern catalogue required by diagnostics (#4233, PR #4236).

- Dataset service-binding range validation uses a dependency-free, fail-closed checker instead of importing `semver`, preserving the public entry's AJV-only dependency contract (PR #4229).

- Release artifact retention and same-tag recovery retry download HTTP 404s with bounded backoff of seven attempts over 60 seconds. Persistent 404s name the artifact and attempt count; other transport statuses, digest mismatches and extraction failures still fail immediately (#4201, PR #4215).

- Published governance exports include their TypeScript declarations, fixing TS7016 for consumers; packaging coverage checks every exported `types` target against the package file allowlist (#4208, PR #4215).

- Fortemi shard/session conformance pins the consumer to `e7d114a8`, with compatible pinned PostGIS and poppler-utils packages and updated runtime/session receipts. Legacy Docker builds use a private context with the required executable mode instead of unsupported `COPY --chmod`, reject unexpected COPY/ADD changes and keep the pinned checkout clean (#4200, PR #4210, PR #4213).

- Fortemi session re-export comparisons report bounded canonical removed/added records, compare object-valued JSON canonically and list all failing files together. When the source shard has no embedding data, verification accepts only seeded default infrastructure: at most one default embedding config, at most one system `default` set linked to it and memberships for notes in the shard, with no embeddings; other differences still fail (#4217, #4200, PR #4230, PR #4238, PR #4243).

- Scoped-recovery fake workers use the launch deadline as their ownership-readiness budget, preventing slow process-identity publication from causing premature exits and `FINAL_OUTPUT_INVALID`. Regression coverage delays publication on both launches, preserves failed-run directories and reports exit/process/final/stderr evidence (#4144, PR #4231).

## [2026.11.6] - 2026-11-15

### Added

- CLI architecture with C4 views, five source-linked runtime sequences, an extensibility guide with a runnable bundle example and explicit in-process trust boundary, and provider/deployment and discovery internals. Retire the old architecture overview in favour of the current 2026.11.x map; document addon `cli_commands`, `decision ask` and `config authorization check` in the reference (#4177–#4180, #4184).

- Direct workers can use declared self-hosted open-weight models through a CLI's OpenAI-compatible endpoint. `parallelism.clis.<cli>.localModels` supplies endpoint, model IDs and checkpoint labels, optional environment-based authentication and an explicit host allowlist. Discovery makes bounded, redirect-free `GET /models` requests, records typed unavailability and local-processing observations, and shares the catalog/cache with vendor sources. Existing signed `(cli, model, role)` qualification, resolution, local-only preflight and concurrency limits apply. Presence and locality declarations do not attest checkpoint bytes, backend routing, telemetry or retention; observation and qualification perform no inference (#4193).

- Read-only cached plugin search through `aiwg marketplace search <query> --plugins` and a discoverable plugin-search skill that hands installation off to install-plugin. Results rank configured marketplace manifests and local caches using dated signals and warn about stale data; search does not fetch, install or change configuration. Codex search support remains deferred (#4084, PR #4109).

- Project-local addons can declare `flows`; flow files are indexed for `aiwg discover --type flow`, and addon validation and `aiwg list --project-local` recognize the inventory using the existing flow schema (#4089, PR #4110).

- Enforced conductor delivery through `aiwg ralph-external --run-conductor`: a systemd user unit protects deliverable paths, hides home and masks the service-manager bus. A localhost MCP `worker-verify-deliver` tool publishes only verifier-accepted, digest-rechecked bytes and records signed delivery receipts; delivery-status checks the current digest against its receipt. Hosts without enforced user-unit namespaces refuse the run instead of degrading isolation (#4131, PR #4135).

- Zero-worker refusals can be delivered through `worker-verify-deliver` using a mutually exclusive `typed_stop` request with `denied` or `blocked` status, a code, blocking rule and `launch_count: 0`. The server publishes canonical JSON under the existing placement rules, signs a typed-stop receipt and reports it through delivery-status; typed stops and worker deliveries cannot replace one another at the same path. The CLI package includes the delivery helper (#4166, PR #4175).

### Changed

- Worker briefs carry every done criterion, and conductor verification checks derive from those criteria, including edge and rejection cases; the worker's own tests alone do not establish acceptance. MCP transport diagnostics distinguish an MCP-server worker from a shell worker launched through MCP `worker-invoke` (#2918, #4147, PR #4155).

- Rule 9 documents the enforced delivery path, confined-conductor restrictions, local-only masking and worktree exclusions, content-directed verification, explicit worker-written artifacts, private run-directory creation and zero-worker typed-stop publication (#4116, #4131, #4136, #4147, #4163, #4165–#4169, #4171, PR #4188, PR #4190).

- The default unpacked package budget increases from 83,500 KiB to 85,000 KiB for the intentional 2026.11.6 content growth; packed-size and file-count limits stay unchanged (PR #4111).

### Fixed

- Launcher and handler help share the provider registry listing, including all 20 provider IDs. The help generator now supplies production provider help (#4182).
- Script-bearing skills dispatch from their declared runtime, entrypoint and CWD, including the existing issue-audit and aiwg-pr native bridge scripts, without skill-specific runner paths (#4183).
- CLI namespace registrations use project-relative sources for in-project bundles, retain external absolute sources, reject traversal and symlink escapes, and report missing source directories through project-local doctor (#4185).

- Worker delivery requires an explicit artifact distinct from the final-output wrapper, launcher exit evidence, an artifact written before confirmed exit and a digest matching any worker artifact claim. Missing artifacts, post-exit changes and check sets containing only existence/metadata probes or no artifact-directed content check are refused before protected checks; guards repeat against the verifier's pinned descriptor. The CLI package includes the guard helper (#4165, #4167, #4168, PR #4174).

- Worker artifact integration requires accepted verification. The conductor guard rejects unverified copies, moves, installs, rsync, redirections and tee transfers, and edits to worker paths outside the handoff brief. `--verify-worker --deliverable` re-pins the accepted artifact, checks its digest and atomically publishes it outside worker-writable roots; blocked and rejected results do not deliver (#4116, PR #4120).

- Conductor guards allow AIWG's own resolve output to be saved through redirection or tee even when arguments or the current directory name a worker tree. Command names, option flags and descriptor duplication are no longer mistaken for transfer sources; worker-file transfers remain guarded. Pin-mismatch refusals explain that plans must be resolved again from the conductor project directory used by the launcher (#4122, #4125, PR #4123, PR #4126).

- Configured `dataPolicy.localOnlyPaths` are hidden inside confined conductor units and checked before MCP worker dispatch. Launches exposing them through worker trees, MCP workdirs, symlink aliases or planned artifacts refuse with `LOCAL_ONLY_PATH_EXPOSED` unless the selected tuple has qualified local-processing facts. Prepared disposable worker trees remove these paths before context deployment, mark tracked exclusions skip-worktree, reject symlinked components and report `excludedLocalOnlyPaths`, allowing cloud work without including the protected files (#4169, PR #4173, PR #4190).

- Confined conductors can launch and inspect workers through the bearer-authenticated localhost workers MCP listener outside their unit. MCP launches create or accept launcher-owned run directories, pass them through verified delivery, and deploy context project-locally for the selected provider. `--bind-ro` exposes CLI installation directories read-only; artifact-write remains disabled on the listener (#4136, PR #4143).

- Stopping a confined conductor's wrapper also stops its named systemd unit, preventing supervisor termination from leaving the conductor running. `--max-runtime-seconds` supplies a unit-level runtime cap that also holds if the wrapper is killed (#4145, PR #4146).

- `--launch-worker` refuses inside a confined conductor with `OG_CONFINED_LAUNCH_REFUSED` before starting a worker and points to MCP `worker-invoke`, avoiding a nested sandbox failure (#4163, PR #4164).

- Verification sandboxes bind granted paths as well as marking them writable, so worktrees and scratch directories remain available when home and temporary directories are hidden. Protected checks retain write, home-read, temporary-directory and network isolation (#4128, PR #4130).

- Tier 0 shell handoffs reserve final and stream paths, refuse existing finals and unresolved predecessor attempts for the same task in that output parent, and use non-clobbering stream capture. Repeated resolved commands cannot overwrite the earlier worker's evidence; brief text stays off argv (#4106, PR #4112).

- The final-output contract includes schema-valid claim, check and claim-evidence examples, distinguishes evidence `{ref,digest}` from artifact `{path,digest}` items, and states that limitations are strings, preventing workers from copying invalid item shapes (#4113, #4115, PR #4114, PR #4117).

- MCP `worker-invoke` loads worker inputs without a bare resolve subcommand, fixing the `Missing role` error on real launches (#4148, PR #4149).

- Shell worker final files containing plain workerClaims JSON are parsed directly instead of as vendor JSONL events, including systemd owned captures. Vendor-shaped output still uses the selected driver's extractor (#4151, #4158, PR #4152, PR #4160).

- Worker context deployment keeps its temporary data/cache index outside the worker tree and removes the scratch directory afterwards, preventing a generated index from exceeding the verifier's tree digest limits (#4150, PR #4152).

- Legacy MCP shell launches receive the launcher's final-output contract through stdin or an atomically materialized prompt file on the worker tree's filesystem. Attached systemd owner launches clear inherited stdin/stdout/stderr capture paths; unobservable legacy exits report `OG_WORKER_EXIT_UNOBSERVED` with the owned `run_dir` remedy instead of a contract error (#4156, #4157, PR #4159).

- Successfully collected systemd worker units count as an empty cgroup only with the required exit evidence, allowing owned capture to confirm termination. Cleanup recognizes `LoadState=not-found` as already collected instead of an ownership mismatch (#4158, #4170, PR #4160, PR #4172).

- MCP worker invocation creates missing run-directory parents inside the conductor project with mode 0700 and rejects symlinked or non-directory components. Missing parents outside the project still refuse (#4171, PR #4172).

- Missing worker briefs report `OG_CONFIG_REFERENCE` with `brief_missing` at `/request/brief` rather than an unqualified-adapter error. Adapters that can build preparatory plans without a brief retain that behavior; real driver failures remain adapter errors (#4161, PR #4162).

- OpenCode workers qualify on both npm `opencode-ai` versions `>=1.18.0 <2.0.0` and official-installer versions `>=2.0.26 <3.0.0`. The qualified installation version selects `--variant <effort>` on 1.x or the `provider/model#<effort>` selector on 2.x; existing permission, model and sandbox checks remain (#4193).

- Managed Ralph identity capture allows a 2-second sampling window and checks child exit on each pass, avoiding false launch failures on loaded hosts; the liveness-chaos fixture's hang allowance increases within its test timeout (#4153, PR #4154).

- Release retention verification retries artifact listings with bounded backoff during API visibility lag, while still rejecting missing, duplicate, expired or mismatched retained artifacts (#4104, PR #4107).

- Socket post-publication audits retry pending third-party components within the existing bounded wait, retaining completed findings, quota pacing and status rules (#4105, PR #4108).

- Public doc staging rewrites links to existing pages excluded from the docsite to repository URLs while keeping missing-page links invalid. The project-local manifest reference is registered under Customization, fixing strict-link failures introduced by the architecture documentation (PR #4189, PR #4194).

- Test reliability: pinned-handle release checks compare directory identity and tolerate descriptor reuse; shell handoffs and shared-runner waits gain bounded headroom and useful failure diagnostics; local-only worktree child processes receive explicit timeouts. Doctor fixture children keep TMPDIR/TMP/TEMP inside their disposable fixture root, preventing installed host CLIs from leaking scratch files into the test lane (#4081, #4195, PR #4119, PR #4121, PR #4124, PR #4127, PR #4194).

## [2026.11.5] - 2026-11-11

### Added

- Bring-your-own-key (BYOK) guidance in the steward and provider capability matrix. Ask to use your own provider key with a harness to get its settings, model selector and verification steps. Hermes, OpenCode, Copilot and Factory guidance includes observed routes; Codex and Muse compatibility remains unverified. Guidance keeps credentials in a child environment or secret-store command, out of configuration and logs, and requires approval before paid verification. A reply alone does not verify the selected provider or model (#4054, PR #4066).

### Changed

- Grok Build deployments now write ordinary AIWG agents and model-worker wrappers to `.grok/agents/*.md`, with native name/description frontmatter and body prompts, and preserve them during cleanup. Grok Build 1.0.77 ignores agent `model:` frontmatter, so deployment omits those pins; role/tier intent is informational and worker model selection stays explicit on CLI `-m`. User-agent discovery and other uncaptured live surfaces remain experimental (#2577, PR #4100).

### Fixed

- Deploying one addon scopes deployment, rule replacement and stale pruning to that bundle's owned outputs. Other bundles' payloads and receipts survive, including the critical `sys-hardware-safety` and `sys-interactive-gate` rules that a single project-local addon deployment could previously delete. Critical rule retirement reports its reason. Shared Flue skill imports still regenerate from all selected bundles, and managed hook scripts still refresh (#4087, PR #4094).

- Project-local addon manifests accept the typed addon flags and inventories required by validation, and new-bundle starters satisfy that contract. Invalid manifests report their validation error instead of becoming an unexplained unknown target. Project-local skills, including their references, deploy to native provider skill roots such as `.claude/skills/<name>/`, where Claude Code loads them, and survive bundled-kernel cleanup (#4085, #4086, PR #4097, PR #4098).

- Factory BYOK model discovery reads bounded custom-model selection fields from Droid's own settings, drops credential fields during parsing and records observations with the probed Droid version, configured account scope and actual endpoint provider. Built-in plan models remain static. The configured `maxContextLimit` becomes the observed input context limit with provenance; an absent limit remains unknown and blocks resolution. Custom models omit unsupported reasoning effort, with documented role settings for opting into not-applicable effort (#3976, PR #4072, PR #4079).

- Factory custom model selectors use Droid 1.0.0's `custom:<normalized-display-name>-<occurrence>` form. The suffix counts earlier matching names rather than the settings array index; ambiguous normalized names are rejected. The invocation boundary rejects the invalid unsuffixed form that previously stopped a qualified BYOK worker before inference. Qualification reports missing Droid, missing Factory/BYOK model configuration or missing current observations before confirmation or writes. Absent CLIs only fail explicitly targeted qualification, and the compact hook-trust notice checks for a real commit (#3976, PR #4068, PR #4080).

- Worker installation loading ignores recorded approvals for CLIs the current project does not configure, preventing another project's policy drift from blocking its selected worker; stdin framing loads only its bound CLI. Qualified direct adapters resolve through the configured provider's worker/health binding, including `providers:factory`, and the Claude adapter identifies itself as `claude-direct`. Selected installations retain signature, digest, trust, drift and workspace checks (#4073, #4076, PR #4075, PR #4078).

- Copilot CLI 1.0.106 workers receive briefs through stdin without `-p` or Markdown `--attachment`, keeping request text off argv. Final extraction reads the last settled `assistant.message.data.content`, requires terminal turn events and no pending tool requests, and rejects malformed, error or unsuccessful output before strict worker-claims validation. The profile targets 1.0.106, allows the documented BYOK environment variables and replays sanitized captures with a fake CLI. Process termination and existing qualification requirements remain in place (#4088, PR #4092).

- Grok Build worker commands pre-allow only `Bash(aiwg discover *)`, allowing discover-first startup in AIWG projects without the headless approval cancellation that could return exit zero. They also pair `--no-subagents` with `--disallowed-tools workflow`, because the workflow tool could still spawn children with the first flag alone. Captured ACP initialize/session/end-turn usage/cancel frames and standalone worktree ownership listings have offline replay coverage; permission defaults and explicit deny rules stay in force (#2577, #4093, PR #4071, PR #4099).

- Experimental Grok Build 1.0.77 native session imports preserve same-ID resumes, explicit fork parent/time metadata and exposed parent-side subagent relationships. Retained update logs preserve text-turn identities across compaction without combining them with rewritten chat history. ACP and TUI compaction records are supported; validated TUI checkpoints contribute checkpoint IDs and prompt indexes without opening referenced files. Prefix digests support deterministic replay and appended turns while rejecting changed, truncated or malformed histories. Missing session kinds stay unknown. Exact-version opt-in, CLI-export fallback and privacy limits remain; compacted tool sessions, attachment/snapshot bytes and other uncaptured live features stay deferred (#2578, PR #4070, PR #4101).

- Free-text discovery queries containing `/` stay lexical instead of supplying path context and activating unrelated path rules. Explicit governed paths still activate their rules. Agent titles use frontmatter names, and the extractor revision forces indexes to refresh (#4082, PR #4095).

- Missing repository-access manifests now name the canonical `.aiwg/aiwg.config` workspace/repos blocks, legacy YAML fallbacks and `aiwg repo-access add` recovery command. The guide explains that registration writes to an existing canonical config (#4083, PR #4096).

- Detached workers that exit before process-group identity capture can be confirmed terminated only when detached-spawn evidence, an empty process group and a bounded descendant scan agree. This permits an authorized retry after an uncaptured exit while still blocking retries when descendants may remain (#4077, PR #4090).

- Allowance-ledger admissions reuse pinned directory handles rather than repeatedly traversing every ancestor, retaining traversal protection, entry checks, exclusive creation, fsync and bounded rescans. The 65-of-70 admission assertion stays intact. Handle-release tests compare directory identity instead of assuming a closed descriptor path cannot be reused, including deterministic descriptor reuse coverage (#4081, PR #4091, PR #4102).

- Socket post-publication audits distinguish `not-queried` components after an early failing batch from missing responses, with counts and explanations in JSON and Markdown; both still count as unavailable. The reviewed `@aiwg/cli` license-score baseline is 0.7, matching `aiwg` and their existing Fortemi dependency. The licensing boundary record clarifies the operator's MIT intent for AIWG and the concrete products' copyleft obligations; no dependency version or license changes (#4064, PR #4069, PR #4074).

- Deployment test shards are rebalanced, Codex reconciliation cases have their own file, and unrelated doctor probes are isolated from reconciliation fixtures, retaining the original assertions while reducing shared-runner timeout pressure (#4063, PR #4067).

### Security

- Hermes prompt-discovery hooks use the fingerprint-checked loader. Deployment names the pending hook-acceptance step, and doctor reads Hermes's allowlist to explain acceptance options without granting consent. Changed managed scripts require acceptance again before Hermes runs them (#4055, PR #4065).

## [2026.11.4] - 2026-11-09

### Added

- Saved approvals through signed authorization grants. In an MCP client with form confirmation, review and confirm a bounded scope once; supported rules, skills, mission approvals and flow gates check for a matching grant before asking again and record a receipt when it applies. Grants stay bound to the repository, workspace, resources, actions, environment, lifetime and use limits. Secret, destructive, production and policy-override actions still require review, and unavailable or unverifiable grants keep the human prompt. `aiwg config authorization` adds list, show, search, explain, revoke and verify, with read-only MCP inspection and status/doctor health reports. Revocation takes effect at the next check. Mission approval prompts remain synchronous when no host authorization binding is configured (#4000, #4001, #4002, #4003, #4004, PR #4013, PR #4014, PR #4015, PR #4016, PR #4022, PR #4023, PR #4024, PR #4038, PR #4039).

- Grok Build support preview based on Linux CLI 1.0.77 captures. Headless output readers handle plain, JSON and both streaming formats, including errors, stop reasons, usage and truncated streams. Session list, search, export and import use the public CLI; an experimental native reader requires an exact 1.0.77 opt-in and falls back to CLI export, whose tool-output omission is recorded. New provider guides, an opt-in inspection smoke and local CLI/schema comparison explain the supported paths. Stable promotion remains deferred pending Windows PowerShell/WSL checks and remaining native-surface captures, including ACP, compaction, resumed/forked lineage, subagents, attachments/snapshots, native headless stores and cross-version drift. Grok Bot and Grok web Build remain separate products (#2577, #2578, #2580, PR #4057, PR #4058, PR #4059).

### Changed

- Rules can declare precedence and whether projects may override them. Optional `rules.precedence` project settings reorder named overridable rules; attempts to override protected rules fail by name. Show, discovery and generated guidance expose the ordering and declared-subject conflict warnings so users can understand which rule applies. Existing enforcement metadata is also validated (#3986, PR #4006).

- Hermes can receive prompt-discovery context through an opt-in hook bridge. Copilot and Grok Build receive discover-first startup guidance because they have no documented prompt-context hook. Copilot's registered rule location now matches its native `.github/instructions` deployment path. The shared harness audit checks these delivery paths alongside OpenCode and the other providers (#3996, #3993, PR #4007, PR #4008).

### Fixed

- Windows deployments accept CRLF agent frontmatter and normalize core-rule bodies before size checks, keeping the existing size limits. Provider staging and worker-owner locks use junctions without requiring symlink privileges, with hard-link publication for lock generation records. These four fixes came from GitHub contributor @GoryGrey (GitHub PR #410, GitHub PR #411, GitHub PR #412, GitHub PR #413; PR #4017, PR #4018, PR #4019, PR #4020).

- Codex sandbox commands no longer stall on synchronous stdin pipes: bounded subprocesses ignore unused stdin and pass input through private temporary files. If temporary storage is unavailable, they fail promptly instead of falling back to the hanging pipe. Codex startup instructions now agree with discover-first guidance, and deployment, doctor and the hook guide explain the saved folder and hook trust required by Codex 0.167, including worker worktrees. AIWG does not grant that trust (#4032, #4035, #4036, PR #4043, PR #4048, PR #4049).

- Discovery ranks explicitly named commands and skills above generic task words, and prompt hooks show only strong matches. Handoff requests route to the checkpoint skill, the handoff template has a useful description, and unfilled placeholders no longer appear as capabilities (#4034, #4053, PR #4045, PR #4060).

- Upgrades adopt unchanged AIWG Codex prompts from 2026.10.x without `--force` when they exactly match the recorded output; edited and unknown prompts stay protected (#4031, PR #4047).

- Global-only user-scope installations are recognized by `aiwg status --probe`, deployment checks and doctor, avoiding false not-configured and half-deployed reports (#4028, PR #4046).

- `aiwg init --jev decline` no longer starts guided planning. Only the documented `--scope`, `--intent` and `--credential` selectors choose that mode (#4029, PR #4044).

- `aiwg use` preserves dangling symlinks and junctions in provider homes instead of reporting a false input-change error. Sockets, FIFOs and other special files are treated as opaque entries and never copied; real changes during deployment still stop promotion (#4025, #4026, PR #4041).

- `aiwg show` reads packaged bodies from the AIWG installation instead of the current project, and skill cards such as `issue-create` render by name without crashing on a non-list relation (#4027, #4030, PR #4040).

- The generic provider now deploys portable Markdown through the shared lifecycle, with the host responsible for loading `AGENTS.md`. OpenClaw declares and writes both `AGENTS.md` and `SOUL.md`, including kernel-only installs. Muse and Grok Build share their adapters' actual bulk-skill roots so registry paths match deployed files (#3997, #3995, #3994, PR #4011, PR #4010, PR #4009).

- Test and CI reliability: align bound-rule and process-metric expectations, exercise Windows lock publication on Linux, centralize Windows simulation with automatic restoration, and check pushed commit identity and signatures in CI (#3986, #4020, #4032, #4050, #3838, PR #4012, PR #4021, PR #4051, PR #4052, PR #4056).

### Security

- Managed Claude, Codex and Muse hook commands load scripts from anchored project or provider-home paths and verify their SHA-256 before execution. User-scope hooks work from any directory, Codex requires another review after script changes, and refresh/doctor detect stale registrations (#4033, #4037, PR #4042).

- Socket audit matching preserves npm package scopes, so scoped findings match their reviewed baseline entries. Two existing Flue runtime findings now have accepted-risk reviews expiring January 7, 2027, with revalidation on relevant dependency changes: the MCP client OAuth CVE on a path AIWG does not use, and the tslib ownership alert for a listed Microsoft maintainer. Dependency versions are unchanged (#3809, PR #3999, PR #4005).

## [2026.11.3] - 2026-11-08

### Added

- Milestone delivery mode for `address-issues`. Ask for `--milestone <name> --dispatch workers` to triage the milestone, give workers bounded tasks, independently verify their changes, and follow the repository's delivery, issue closure and post-merge CI policy. Worker-brief and verification-checklist templates keep acceptance checks explicit. `--dry-run` previews the plan without launching workers or changing the repository or tracker (#3916, PR #3989).

- Read-only firewall exposure analysis and host hardening assessment skills. They relate listeners, Docker published ports and firewall captures, flag missing port bind addresses, and report findings and recommendations without changing host rules or services. Incomplete or unsupported evidence stays unknown instead of proving a port closed (#3884, PR #3990).

- Jev runtime credentials can use a `decision.jev.credential` OpenBao reference resolved at call time over verified HTTPS, with AppRole IDs in the native secret store and the session token kept in memory. Environment credentials take precedence, followed by the reference and then the existing file. An unavailable reference returns `credential-unavailable`; doctor reports the source and path without the value (#3871, PR #3983).

- Factory/droid deployment and doctor now explain when project hooks need folder trust or a git repository with at least one commit. The checks are read-only and leave granting trust and creating commits to the user (#3976, PR #3984).

### Changed

- Planning cards and examples, intake options, regression and research gap reports, investigation plans, and media-marketing-kit templates now ask for scope, roles, passes, prerequisites and acceptance gates in place of time and effort estimates. Fields recording observed chronology or operator commitments remain (#3957, PR #3982).

- This repository's context now explains that local artifact mode keeps payload in `.aiwg`, while `.aiwg-location` and `AIWG_ARTIFACTS_PATH` select an external root. Cached model observation context was also refreshed (PR #3980).

### Fixed

- `aiwg dataset status` rejects a missing run ID before looking up a run, instead of looking up `undefined` and returning `DATASET_RUN_NOT_FOUND`. The guide now shows `status <run-id>` (#3815, PR #3992).

- `aiwg use` validates `--provider` and `--platform` before initializing configuration, so comma lists and unknown providers no longer leave an invalid provider entry behind. Comma-list errors point to `--providers`; project-local adapters are still supported (#3958, PR #3981).

- The Claude direct-worker profile accepts CLI versions `>=2.1.295 <2.2.0` at both version checks, so a patch update such as 2.1.319 no longer fails the exact 2.1.295 pin (#3845, PR #3988).

- The Socket audit baseline now records the review of the already-shipped glob 14.0.2 artifact, so its expected filesystem access and bundled in-memory cache calls no longer fail the post-publication audit against an older 13.0.6 review. Dependency versions are unchanged (#3979, PR #3985).

- Test reliability: add an offline discovery-bootstrap and refresh audit across all 18 named harnesses, with a documented capability matrix and remaining gaps, and record runner headroom before coverage checks to help diagnose load-related failures (#3935, #3977, PR #3991, PR #3987).

## [2026.11.2] - 2026-11-07

### Added

- Session handoff documents through `aiwg checkpoint create --handoff`. Add `--scope`, repeatable `--todo` and `--constraint`, and related `--artifact` paths to save a handoff and a short next-session prompt beside the checkpoint. Missing details stay marked for completion. `list` marks handoffs, and `recover` prints the prompt and document paths without changing files. Checkpoint records are validated on write and load; 2026.11.1 records still load. The updated checkpoint skill also ships in the plugin copy (#3903, PR #3920, PR #3922).

- Discoverable bug, feature, tester and imported-report templates, plus a PR description template. Issue, comment and PR skills now point to their output templates, and the packaged CLI includes the helper needed to ship the issue-template copies (#3931, PR #3933, PR #3934).

- Template links in `aiwg show`, `aiwg discover` and prompt-time suggestions. A component shows its Templates, a template shows Used by, and discovery lists up to three related templates. These links ship in the prebuilt package and work without a local index. Template and flow references are indexed across supported path forms, missing template targets fail mention lint, and broken references are corrected, including new custody-log, evidence-manifest and artist-profile templates. Bare filename mentions resolve only to sibling files, avoiding unrelated template matches. Package size budgets account for the added template links (#3929, #3930, PR #3937, PR #3938, PR #3941).

- `aiwg discover` builds a missing or empty project index on first use and then answers from it. It prints a short notice when building. Prompt-hook lookups and `--no-build` stay read-only (#3890, PR #3893).

### Changed

- The output policy now requires issues, comments, PRs, reports and workflow artifacts to use their discovered template and fill every required section. Issue composition and PR delivery warn about missing required headings without blocking; optional sections stay optional (#3932, PR #3936).

- Issue progress templates report acceptance criteria met and pending, verification, blockers and dependencies. They no longer request percentage-complete, effort or timeline estimates; observed timestamps remain (#3944, PR #3956).

- Prompt-discovery instructions now ask for discovery as the first tool call and require a lookup before declining weak matches. Long requests give more weight to the leading intent and less to incidental words and code spans, so weak matches no longer appear certain. A fallback search restricts the component type only when the request asks for one, and hooks skip harness notifications and system turns (#3889, #3952, PR #3894, PR #3899, PR #3959, PR #3961).

- Generated workspace guidance describes the resolved artifact location: repository-local `.aiwg` holds payload when no external root is configured, while `.aiwg-location` and `AIWG_ARTIFACTS_PATH` select an external root. This repository's provider context was also regenerated with the no-attribution rule, current providers and Muse's efficiency-only role scope (#3870, PR #3950, PR #3904).

### Fixed

- Codex prompt discovery now uses project `.codex/hooks.json` with the event names and context format Codex 0.165 reads. The packaged CLI supplies the hook, its launcher works from nested project directories without embedding an absolute project path, and managed-block repair preserves user sections. Deployment and workspace checks explain that the project must be trusted and the hook reviewed in Codex; AIWG does not grant trust or change global Codex settings (#3888, #3901, PR #3896, PR #3955).

- Factory/droid hooks now live in `.factory/hooks.json` in droid's top-level event-map format. Refresh reads both the old and new shapes, migrates managed settings entries while preserving user hooks, and detects missing or outdated hooks. Interactive droid receives prompt discovery and a refresh preflight. Because `droid exec` runs no prompt hooks, its startup instruction calls for discovery first and reading the output template; the request travels safely through stdin. The direct-worker profile targets droid 1.0.0, passes an available `OPENROUTER_API_KEY` to custom-model workers, and uses supported model IDs instead of the rejected heavy/medium/light aliases. Custom-model overrides remain available (#3942, #3946, #3969, PR #3945, PR #3947, PR #3948, PR #3971, PR #3972, PR #3973).

- Discovery-hook instructions send request text through `aiwg discover --stdin` using a quoted heredoc, so backticks and shell substitutions in a request stay data. Rules-index summaries tell the assistant to fetch a full rule when the task or discovered component needs it, after discovering the request, instead of opening every rule first (#3946, #3900, PR #3953).

- Refresh detects missing or outdated managed hook registrations, hook script bytes and rule versions, names the affected items, and preserves recorded operator edits. Refresh after `aiwg use all` also keeps composed deployment ownership instead of releasing managed Claude hooks and the framework manifest (#3887, #3898, #3924, PR #3895, PR #3925, PR #3954).

- Discovery can answer from an existing index when storage is read-only, with one warning and `stale: true` in JSON. Without a usable index it fails with guidance naming the writable location to set, instead of an uncaught permission error (#3902, PR #3907).

- Source-git installs check the prebuilt index's package version and source digest, so an older index is reported as stale. Doctor and refresh, including quiet JSON output, give the checkout-specific rebuild command (#3914, PR #3963).

- Shared setgid workspaces retain group access to non-secret configuration, receipts and firewall baselines, and decision journals accept group permissions when the group matches. Replacements preserve the original mode, secret files stay private, and doctor offers a permission report and explicit repair. The earlier ACL-probe implementation and its bounded-process follow-up were reverted; the replacement uses filesystem metadata without spawning subprocesses on the write path (#3912, #3869, PR #3923, PR #3926, PR #3928, PR #3960).

- Context-firewall checks compare recorded source hashes for provider-transformed artifacts and read kernel-skill receipts, so refreshed managed skills verify and edited copies report stale (#3913, PR #3962).

- Context checks ignore truncated, redacted and placeholder credential examples while retaining real-token detection. Doctor and migration refusals locate findings as path and line. Findings confined to nested repositories or AIWG projects are advisory for the parent workspace; root-scope findings keep their severity (#3868, #3891, PR #3951, PR #3897).

- Compact bound-rule pointers and trimmed `security-auditor` and `rlm-agent` definitions keep those deployed Codex agents below the 16 KiB dispatch ceiling. Size lint measures deployed bytes, and doctor names oversized source renders instead of recommending a refresh that would write the same oversized definition (#3910, PR #3927).

- Managed worker briefs name the exact final-output path and include a minimal `workerClaims` example. Invalid output reports whether the file is missing, misplaced, malformed or contains an invalid artifact, and lists possible root-level output filenames without trusting their contents. Launch refusals explain unsupported options and non-empty run directories, including how to correct the command (#3882, #3883, PR #3918, PR #3917).

- Doctor resolves worker readiness using each role's mapped task class and existing qualification records. A role blocked only by premium authorization is a warning rather than a false not-ready error. Policy mismatches behind `OG_ADAPTER_UNQUALIFIED` name the changed policy, worker tree and recovery command. The worker installation loader also keeps the managed launcher's ESM-only import path loadable (#3906, #3851, PR #3919, PR #3967, PR #3970).

- Issue queries and creation explain missing initialization, empty results and tracker authentication failures instead of silently succeeding or showing a raw 401. External queries do not fall back to local storage, and issue skills explain filing from mapped workspaces (#3915, PR #3964).

- Defensive credential reports that merely name protected files need authorization under the balanced profile instead of being rejected as exfiltration. Actual credential-access or exfiltration instructions remain rejected, and blocked output lists the triggering statements (#3867, PR #3966).

- Doctor reports delivery-branch availability as information in non-git workspaces and when the branch exists only remotely. Delivery configuration warnings remain (#3911, PR #3965).

- Test reliability: isolate discovery indexes, align deployment lanes and Factory and prebuilt-index fixtures, split doctor cases, and stabilize group-cycle, redaction-growth and tmux-delivery checks under load. The npm mirror verification job checks out the repository before running its scripts (#3908, #3906, #3942, #3866, #3863, #3849, #3806, PR #3909, PR #3939, PR #3940, PR #3943, PR #3949, PR #3968, PR #3974, PR #3975, PR #3892).

## [2026.11.1] - 2026-11-06

### Added

- Prompt-time discovery hook. When a new request arrives in Claude Code or Muse, a read-only `aiwg discover` runs and the top 3 matching skills, plus the steps to load them, are added to the model's context. It skips short acknowledgements, option picks and slash commands, gives up silently after 1.5 s (`AIWG_PROMPT_DISCOVERY_TIMEOUT_MS`), and can be turned off with `AIWG_PROMPT_DISCOVERY=0`. Codex and Hermes are not covered yet (#3858, PR #3877).

- Delivery settings for PRs and merges. `aiwg run skill aiwg-pr` opens and merges pull requests. `delivery.merge` chooses `local-signed`, `local` or `tracker` (default `tracker`), and tracker actors can reference a credential by store name or environment variable. Signed merges stay optional: with signing configured and no merge route set, a merge stops and asks the Steward to set one (#3862, PR #3876).

- `aiwg checkpoint create`, `list` and `recover` store lightweight checkpoint records under the artifact root's `checkpoints/` folder. `create` takes `--name`, `--phase`, `--step`, repeatable `--artifact` and `--note`, and records the working directory and git HEAD when available. `list` shows the newest first (`--json` for machine output). `recover` reports where to resume and never changes the repository (#3860, PR #3873).

- Opt-in conductor guard for worker-written code. Set `defaults.workerSelection.guards.denyConductorWorkerExecution: true` in `models.json` and redeploy Claude. The conductor hook then denies shell commands that run or import code from a worker tree, and points to `aiwg ralph-external --verify-worker`. Reads of worker diffs stay allowed. The guard is off by default (#3833, PR #3841).

### Changed

- The kernel skill-discovery rule now requires `aiwg discover` for every new directive, not only requests that mention AIWG, a framework, or words such as skill or workflow. Continuations of a directive already discovered are exempt (#3861, PR #3875).

- `aiwg discover` is faster, quieter and ranks results better (#3859, PR #3874). A lookup took about 2.8 s under load and now takes about 1 s; the 500 ms target is not yet met. The stale relationship-table notice no longer prints on every call (it shows with `--verbose`, and real index errors still appear). A single shared trigger word no longer scores as a full match. Deployed skills are reported as installed. Session-continuity and test-repair intents are recognized. A usable prebuilt index is kept as shipped, so `aiwg use` no longer writes a per-root framework index beside it.

- Address-issues status and escalation comments no longer end with an "Automated by AIWG" footer (#3819).

### Fixed

- Worker termination under load: a fast-exiting worker is confirmed as stopped instead of reported as uncertain, and transient unreadable-process checks are retried within the existing 2 s budget. A process group whose members are all zombies counts as terminated, and unreaped zombies no longer count as running outside spawn-time identity capture. The reason a termination proof stays unconfirmed is kept in the exit record (#3835, #3840, #3842, #3854).

- A flagless relaunch of a task is refused while that task's earlier attempt is unconfirmed, and the refusal names the open predecessor (`OPEN_TASK_PREDECESSOR`). A brief or group change after a failed attempt goes through `--retry-correction`, which requires owned-stop proof and records the old and new brief and group digests (#3831, #3836).

- Each worker attempt's stdout, stderr and output files are copied into a read-only `.captures-<run>` directory, and their digests are recorded in `exit.json`. A retry or launch that would reuse an earlier attempt's capture or output path is refused, even after the old files are deleted (#3832, #3843).

- `aiwg ralph-external --launch-worker` rejects a relative `--invocation`, `--run-dir` or `--retry-of-run-dir` when parsing the command, and the error names the flag. Before, the launch created a run folder and then failed with an unnamed stack trace (#3857, PR #3865).

- `aiwg models resolve` no longer blocks every group with "free disk not detectable" when the final-output folder does not exist yet. It checks free space on the nearest existing folder the output will land on (#3856, PR #3864).

- `parallelism.max_parallel_subagents` counts only this workspace's workers and unattributed ones, so workers from other projects no longer use up this project's ceiling. `max_workers` and tuple caps still count every worker (#3848, PR #3850).

- Workers are attributed to their workspace and group. Workers from other projects count only against host capacity, and workers from another group count only against that group, so they stop taking this workspace's review slot. A blocked admission reports `OG_HOST_ATTRIBUTION` or `OG_HOST_CAPACITY` and lists the counted workers (#3779, PR #3824).

- Parallel `aiwg use` runs from different projects serialize writes to shared user-home provider paths. A waiting run reports that it is waiting and gives up after 120 seconds. A multi-provider deployment continues after one provider fails and reports each provider's result (#3802, PR #3823).

- `aiwg update all` no longer runs out of memory when the project root is the home directory. Ownership snapshots keep file bytes only where they are needed, and other provider data is recorded by file metadata (#3846, PR #3847).

- Ralph loops keep running through unreadable snapshot files, which are recorded as partial-snapshot warnings, and through setup failures before the worker starts, which are retried once. A loop stops on a repeated identical failure. Prompt templates now ship in the npm package (#3792, PR #3818).

- The Node Flue example no longer crashes at startup in package mode. Its skills load through generated imports (#3822, PR #3828).

- Index-mode upgrades remove stale flat artifacts by their recorded bundle owner. Upgrading verbalized-sampling removes its unchanged old `content-diversifier` agent even while writing-quality still ships that name, so manual deletion is no longer needed for unchanged, recorded copies. A shared name survives while any recorded owner still ships it. Edited, operator-owned, unrecorded and copy-mode files are kept (#3807, PR #3830).

### Dependencies

- `@aiwg/flue` requires MCP client 2.3.0. The Flue example apps override the MCP client, MCP SDK, MCP server and undici to fixed releases (client and server 2.3.0, SDK 1.32.0, undici 7.30.1) for the Flue 2.3.0 dependency advisories. The setup guide documents the overrides an app needs (#3821, PR #3829).

- `@aiwg/flue` declares `@earendil-works/pi-ai` and `@earendil-works/pi-agent-core` peers at `~1.4.0`. Flue 2.3.0 fails to load with pi 1.5.0 (released 2026-11-02), so fresh installs of `@aiwg/flue` 2026.11.0 broke with "does not provide an export named 'Type'". A fresh install now resolves pi 1.4.x (#3885).

- `@fortemi/core` now uses AIWG's zod 4.6.7 through an npm override, which fixes GHSA-mrhx-c7xc-m3w5 (memory exhaustion on oversized constrained collections) in the zod 3 copy it carried. No `@fortemi/core` release supports zod 4 yet; the override goes once one does (#3774, PR #3880).

- The CLI and VS Code extension move to glob 14 and minimatch 11, which fixes GHSA-3g3m-2fjr-6pw4 and GHSA-g3hv-75wg-m249. Sub-project lockfiles now get the 7-day release-age gate (#3855).

### Documentation

- The workspace guide states the signed local merge policy for this repository and records the one accepted exception (#3839).

- The workspace guide describes the tag-push release route that publishes to npm.

- The worker attribution guide links to the Install, Connect, and Verify onboarding page, which fixes the documentation audience check on main (#3826).

### CI/Testing

- The worker launch tests' fake worker waits for ownership up to the launcher's hard timeout instead of a fixed 2 s, and reports the last record it saw when it gives up (#3878, PR #3879).

- Package file budget raised from 8,000 to 8,800 files, because the shipped discovery corpus includes blog posts. Packed and unpacked size limits are unchanged. The crash marker used by the default tests is now written atomically (#3811).

- The provider deployment test lane runs in two serial shards in CI, so each shard stays under the hang-report limit (#3812).

- Package-install tests reuse the packaging job's npm cache (#3814).

- The Gitea npm mirror exempts the four first-party packages from the release-age gate at their exact released version, so a mirror fetch right after a release no longer fails with ETARGET (#3813).

- Bundle reconciliation CLI tests run in about 275 s instead of about 1,100 s on titan, with the same 15 cases (#3810, closes #3808).

- The root-run unit suite asserts that capture-seal tampering is detected, since root ignores the read-only permissions (#3844).

- The ENS-RUN-04 decision tests keep their non-timeout cases off the 10 ms real-time deadline (#3834).

- The T-OG-13 registry pins the ralph resilience tests (#3825).

## [2026.11.0] - 2026-11-01

### Added

- Cloudflare-target Flue generation with Worker-bound remote tools, a pinned
  package-mode example, and local workerd qualification for skills, delegation,
  project-bound artifacts, restart/resume, abort and authentication, plus a
  manual-only deployed check (`npm run test:flue-cloudflare-deployed`, never in
  CI). One manual deployed run passed all seven cases on Cloudflare (#3127).

- MIT `@aiwg/flue` peer-only package: static bundle skills, manifest-selected
  specialist factories, remote and Node MCP helpers. Flue `use --package`
  imports package skills and persists the mode across update/refresh (#3122).

- Authenticated, project-bound Streamable HTTP MCP transport through
  `aiwg mcp serve --transport http`, with a restricted tool surface, rotating
  token files, bounded sessions, Host/Origin validation and cancellation.
  Flue 2.3.0 remote client coverage and setup guide: `docs/providers/flue-remote.md`
  (#3124). Stdio remains the default.

### Changed

- Experimental Flue deployments now honor per-provider bundle declarations,
  include standard-tier skills, and generate static skill imports and manifest-selected
  specialists. `aiwg-utils` is now opt-in for Flue. `use`/`remove --declare` edit
  intent without changing files; update and refresh deploy pending entries and
  prune undeclared bundles while preserving operator edits (#3801). Additive
  framework passes remain expected. Per-provider copy mode persists across
  refresh/update and keeps files until an explicit removal.
- The verbalized-sampling addon's agent is now `verbalized-content-diversifier`.
  It previously shared the name `content-diversifier` with the writing-quality
  agent, so installing both addons made one overwrite the other.
  An existing `.claude/agents/content-diversifier.md` (or the matching file for
  your provider) that came from verbalized-sampling is not removed automatically;
  delete it after updating unless writing-quality is installed.
- Copy-mode deployments now remove a skill's old-tier copy when it moves between
  the kernel and standard tiers, but only if the copy is unchanged; edited copies
  stay with a warning. Index mode again deletes stale skills that carry only the
  legacy `.aiwg-managed` marker.

### Fixed

- Existing `.aiwg/aiwg.config` files with older or partial `installed` records
  load again; strict checks apply only to newly written records.
- The post-publish Socket audit now waits, with bounded backoff, for Socket to
  finish scanning the just-published AIWG packages instead of reporting
  `unavailable` minutes after publish. Blocking alerts, score regressions and
  validation errors still fail immediately.

### Dependencies

- The VS Code extension lockfile resolves `@azure/msal-node` 7.1.2 through
  `@azure/identity` 4.14.1, closing a high Dependabot alert (#3774). This used a
  one-time, operator-authorized exception to the 7-day release-age gate. The
  nested `zod` 3 under `@fortemi/core` stays until a `@fortemi/core` release
  supports zod 4.

## [2026.10.19] - 2026-10-31

### Added

- Experimental Flue 2.3.0 **Node app target** through
  `aiwg use <framework> --provider flue`. Kernel skills deploy to
  `.agents/skills/<name>/SKILL.md` through existing copy and platform
  transforms, with Flue frontmatter validation. Composed WORKSPACE.md and
  AIWG.md context and core rules are inlined into cwd `AGENTS.md`, because
  Flue reads its bytes without following links. Operator text outside AIWG
  markers survives redeployment. The provider is registered in provider
  definitions, the capability matrix, doctor and docs; it is an app target,
  not an orchestration worker CLI (#3121, architecture #3120).
- Generated `src/aiwg/tools.ts` exposes exactly `aiwg_discover`, `aiwg_show`
  with governing-rule drill-in, and `aiwg_artifact_write`. Strict Valibot
  input schemas mirror the authoritative MCP tool schemas. The tools use
  the MCP SDK 2.0.0 stdio client to reach AIWG's existing MCP server as an
  app child process, with no network listener. Flue's trusted-code
  `createMcpConnection` route builds HTTP/SSE transport and cannot carry
  stdio. Artifact writes go through AIWG's artifact tool and remain
  contained to the configured artifact root (#3123, #3124).
- Generated `src/aiwg/specialists.ts` supplies exactly **Code Reviewer** and
  **Test Engineer** delegates from canonical sdlc-complete agent bodies,
  using the existing transforms. They mount only the three AIWG tools and
  inherit the app model unless the operator pins one. A fixed exported
  roster owns this slice; it introduces no new configuration. Ownership
  receipts cover the module, removal and preservation of operator edits
  (#3122).
- A conventional `db.ts` selects durable SQLite state at
  `.flue-state/state.db`, with `.flue-state/` added to `.gitignore`. State
  stays outside `.flue/`, whose presence changes Flue's app source root and
  can hide `src/`. Existing operator database modules are reported and
  preserved. Deployment outputs have ownership receipts; removal undoes
  generated output while retaining operator files (#3121, #3125).
- `examples/flue-node/` provides a minimal Flue 2.3.0 app pinned to the lab
  lockfile. Its assistant imports deployed AIWG tools and specialists and
  reads the model id from the environment. Run
  `aiwg use sdlc --provider flue` before starting it. Prompt-first onboarding
  in `docs/providers/flue.md`, linked from the provider inventory, states
  verified versions and scope. Artifacts land in the project's AIWG artifact
  store, for example `.aiwg/reviews/example.md` (#3126).

### Changed

- Flue deployment follows the accepted Node-only architecture (#3120).
  Cloudflare (#3127), sandboxes, approval hooks, a network MCP gateway,
  user scope and the importable `@aiwg/flue` package are outside this
  experimental slice. The #3124 transport work is limited to local stdio;
  it does not ship a remote gateway. The delegate roster is fixed rather
  than configurable (#3121, #3122, #3123, #3124).
- Every workflow running release-slow, including the npm publish job,
  provisions the example's locked dependencies first. The lane-inventory
  test pins the added deployment and release-slow files (#3126).

### Fixed

- A first `aiwg use sdlc` now retains the framework's rules through addon
  projection passes; previously the last addon projection dropped them
  until a second run. `use` forwards the requested deployment mode as
  internal `--rule-selection-mode` to every pass. The projector augments
  its configuration snapshot in memory, without writing installation
  metadata early. Existing installation records and operator pins retain
  precedence. Logic lives in `tools/agents/use-rule-selection.mjs` behind
  a small change to the existing handler (#3786).
- Citation title resolution now blocks on a runner-up only when it is within
  0.25 of the winning score. `Extremely randomized trees (2006)` resolves
  with a 1.000 winner against a 0.711 wrong-year runner-up. An exact title
  one year off receives `year_mismatch` only with corroboration: merged
  source evidence of both preprint and venue versions (arXiv id and
  published DOI), a verified supplied identifier, or a matching supplied
  first author. An arXiv id alone is insufficient. Other year
  contradictions produce `year_conflict`, naming both years and requiring
  review, rather than `title_ambiguous` and a request for an author.
  Non-integer years are ignored; merged records preserve source lists.
  `Planning-oriented autonomous driving (2023)` resolves to arXiv
  2212.10156 / DOI 10.1109/cvpr52729.2023.01712 with `year_mismatch`
  (#3794, follow-up to #3780).
- Flue MCP initialization now has a 10-second bound and honors abort,
  instead of hanging forever when a started child never answers
  `initialize`. The transport always closes so a silent child is reaped
  (#3123, #3124).
- Flue removal explicitly reports preservation of edited generated files
  with stale receipts. Database discovery follows `.flue/`, then `src/`,
  then the project root. Static config inspection recognizes only a
  top-level `db` entry in the exported configuration, without evaluating
  app code, and checks all Flue 2.3.0 config filenames and extensions in
  their priority order. An explicit operator database produces a warning
  and suppresses database generation and ignore changes; nested `db:` keys
  no longer suppress generation. Ignore-line normalization handles leading
  and trailing slashes, `/*` and `.flue-state/**` without duplicates.
  The receipt schema references optional file preimages while remaining
  compatible with legacy manifests (#3121).

### Testing

- First and second deployments have matching rule sources, bytes and
  indexes: `use sdlc` 77/77, `use all` 37/37 and `use all --copy-all`
  98/98. Removal still retires framework rules (#3786).
- Citation regressions reject different works with the same title one year
  apart, retain all #3780 cases and distinguish year findings. Four
  safeguard mutations fail tests, and an additional mutation catches the
  permissive arXiv-only one-year tolerance (#3794).
- Flue tool schema parity checks exact required-field sets and nested
  `additionalProperties`; unit tests reject non-strict Valibot objects.
  Receipt fixtures cover valid, invalid and legacy preimage manifests
  (#3121, #3123, #3124).
- The offline release-slow end-to-end test copies the example and uses a
  scripted model provider, with 600 seconds per child deployment. It checks
  public deploy/remove, discovery, show with rules, skill activation,
  delegation to both shipped specialists, contained artifact writing and
  byte-identical preservation of the example's own files on removal
  (#3122, #3126).
- All eight durability checks now run in release-slow against provisioned
  example dependencies, extending the manual lab smoke. Flue 2.3.0 tests
  inject a scripted provider through Flue `setProvider` and Pi
  `createProvider`; they check restart/resume, observable abort mid-tool,
  later reconciliation, rival owner/dispatch fencing and absence of writes
  under `node_modules/.cache`. Rival dispatch uses the same conversation
  and asserts fencing in a separate scenario because admission fences the
  original writer. These checks do not establish active-active ownership
  (#3125, #3126).
- The commit record reports a live OpenRouter / Claude Haiku 4.5 run
  completing the full Node flow, with its artifact at the project's AIWG
  artifact root (#3126).

### Dependencies

- The Node example pins Flue 2.3.0 through the lab lockfile; the AIWG tools
  use the MCP SDK 2.0.0 stdio client (#3123, #3124, #3126).
- Dependency remediation #3774 remains deferred. The msal-node fix through
  `@azure/identity` 4.14.1 becomes eligible on **2026-11-05**. The zod fix
  waits for an upstream Fortemi release on zod 4. Neither fix ships here.

## [2026.10.18] - 2026-10-30

This release also carries everything prepared as 2026.10.17, which was tagged
but never published (its publish gate stopped on a hosted-runner timeout).

### Added

- Deploys record every artifact and settings contribution through the existing
  ownership receipts: agents, commands, rules, skills, hooks, settings keys and
  MCP entries, with SHA-256 content digests and shared ownership. Redeploys
  are idempotent. Existing deployments keep working; unresolved owners are
  reported rather than reconstructed by guessing (#3769).
- `aiwg doctor --resources` and resolve admission include collection time,
  evaluation time and snapshot age. The new positive dispatch threshold
  `max_snapshot_age_seconds` defaults to 300 seconds (5 minutes), combines
  across layers by MIN and cannot be loosened above that default. Older
  snapshots are `stale`; missing, malformed or future-dated collection times
  and missing required signals are `unavailable`. Both states refuse launch
  admission with a named reason. Host snapshots no longer reuse the model
  resolver's 168-hour observation window. Local collection uses the report's
  clock; supplied snapshots retain their source collection time. The config
  schema, frozen mission-v1 fragment and manifest digest are updated together
  with a documented disposition (#3301).
- `aiwg mc summary --ledger <path> [--json]` reads an existing Mission
  conductor ledger without synchronization, writes or a new store. It
  separates accepted work (a codec-valid accepted worker result with retained
  independent review rounds and non-empty evidence references), completed
  work (an executed checkpoint or bound execution result without acceptance),
  failed checkpoints and unknown work. Routed-only, plan-only and
  checkpoint-only cycles never count as accepted or completed. Unrecognized
  string execution modes are accepted by the CLI guard and classify every
  cycle as unknown with the mode in the reason (#3772).

### Changed

- The artifact query engine is split from its 2,833-line implementation into
  12 focused modules for corpus, entries, index, matching, options, rules,
  scoring, discover, discover output, show, show card and show load. The
  existing facade and public API remain; code moves preserve logic, exports
  and dependencies, with each new module under 500 lines (#3768).
- Deployment provider code now sits behind the existing base facade in
  focused `base-*.mjs` modules; option, support and command-mirror handling
  moves into `deploy-*.mjs` helpers. Command mirrors keep their prior set,
  run when `deployCommands` or `commandsOnly` is set even without a policy,
  and retain the original CLAUDE.md hook order. Removal handlers and Mission
  Control handlers are split behind their existing facades. The regenerated
  mission inventory follows behavior code into `base-behaviors.mjs`
  (#3769, #3772).
- Thirteen pending documentation sections enter the docsite through the
  existing manifest and collector, covering agent-loop, aiwg-utils,
  auto-memory, decision-engine, media-curator, research-complete, rlm,
  sdlc-complete, testing-quality and voice-framework. Task sections lead with
  assistant requests before command references. The Media Curator archival
  section is preserved in its canonical source; unpublished voice-page links
  use GitHub URLs, and six stale plugin copies are regenerated (#2528).
- The first-class gates ADR documents shipped ownership, artifact models,
  inheritance, project policy, evaluation, insufficiency and refusal,
  HeldoutFrozen and signed first access (refs #3747), D29 adoption and limits,
  and proposed migrations. The operator accepted its ownership and trust
  boundary on 2026-10-30. Acceptance authorizes neither live runs, promotion
  nor default activation. Stale shipped-status claims and a contradictory
  CLI paragraph in the gates guide are corrected. D23 and D17 migrations
  follow; #2836 and #2837 remain alternates (#2825, #2834, #2835).
- D23 comparative replay derives a GateBinding from its existing
  preregistration and uses the shipped evaluator for non-inferiority,
  error-bound, reviewer and integrity criteria. Slice, support, budget and
  reproduction checks, reviewer-pending HOLD and compromise ROLLBACK remain.
  The offline writer retains the derived binding and report beside the
  unchanged comparative report; frozen evidence is untouched. The
  non-inferiority margin is a binding parameter, and GatePack.v1alpha1
  `marginBps` additively accepts a parameter reference or integer. Plans with
  paired/error methods other than frozen Newcombe-10/Wilson are refused.
  Per-slice failures are deduplicated; registry code is split into composition,
  tightening, validation and observation modules under 500 lines (#2834).
- D17 diagnostic thresholds move from duplicated protocol, scorer and schema
  constants into one binding policy evaluated by the shipped evaluator.
  Protocol validation still requires exact canonical equality against a
  private frozen v1 snapshot; mutating the exported protocol cannot redefine
  thresholds. D17 keeps its original integrity ceiling and independent
  never-PROMOTE ceiling, including when a binding returns PROMOTE or the
  separate calibrated D09 route runs. Empty native measurements are unknown.
  Retained fixture parity and provenance are registered with a disposition
  (#2835, refs #2825, #2834).
- Repository tooling: `tools/git/push-origin-as-roctinam.sh` refuses to
  push a commit with the wrong author or committer identity, a missing or
  foreign signature, or an attribution line.

### Fixed

- `aiwg remove <framework>` now undoes a recorded deploy's files, settings
  and hook entries. Dry runs and removal use the same receipts and report
  the same preserved files. Agents, commands, rules and skills are deleted
  only when owned by that framework and their current digest matches.
  Edited files, shared files and files without receipts are kept and
  reported; shared files lose only the departing owner. Contradictory or
  duplicate receipts block deletion of the path. Deletions, receipt updates
  and the `aiwg.config` write form one backed-up transaction that rolls back
  on failure. Legacy deployments without receipts are kept and reported;
  historical provider-wide `deployedTo` counts are not treated as framework
  ownership (#3769).
- Removal restores only settings keys and hook entries still owned by the
  framework. Receipts retain shared ownership and pre-deploy bytes; operator
  edits to the same keys or hook arrays are kept and reported, shared values
  stay with remaining owners, and stacked `mode` values restore in either
  removal order. Partial removals retain unresolved contributions for retry.
  Original bytes are restored only while the file still matches deploy
  output, preserving comment-only YAML and TOML edits. Deploys still write
  `aiwg.mode` only when creating `.claude/settings.json`, and record that
  creation for undo; `--no-attribution` deploys do not touch settings.
  User-scope agent, command, rule and behavior removal checks recorded
  digests and remaining framework names. Legacy user records without a
  digest retain name-based removal with an explicit report. Legacy skill
  sidecars are no longer misreported as operator files (#3769).
- CLI and MCP `discover` and `show` agree on kernel-pinned bound rules.
  Delivery mode filters ambient query-derived matches only; rules explicitly
  bound by a component or projected flow remain in required checks and bound
  rules, marked with activation `kernel` when pinned (#3768, refs #2313).
- `aiwg models resolve --format shell` collects and deduplicates the plan's
  existing blocking diagnostics, including excluded-candidate diagnostics.
  A refused launch prints its reasons on stderr, exits 2 and leaves stdout
  empty instead of returning an empty diagnostics array. JSON output remains
  unchanged (#3770).
- The VS Code extension watches `.aiwg/aiwg.config` and the legacy
  `.aiwg/aiwg.config.json` through one pattern. Create, change and delete each
  refresh the sidebar once; the watcher belongs to the activation context.
  The initialization prompt checks the canonical file first with the legacy
  name as fallback, preventing an init offer for an initialized project
  (#3771).
- VS Code deactivation drains registered subscriptions and clears module
  references. Reactivation retains exactly one listener set, fixing the leak
  found by real-entry-point lifecycle tests (#2314).
- `aiwg corpus resolve` resolves a lone candidate at or above threshold when
  its year or author corroborates the reference, even if another source
  times out. Competing candidates or references without a year or author
  retain generic-title caution; a sole candidate contradicting a supplied
  year stays ambiguous. Disambiguation no longer requests a year already
  supplied. A preprint/publication pair merges when normalized titles match,
  author lists overlap and years are within two, including CrossRef
  `10.52202/...` with `10.48550/arxiv...` and SSRN with journal DOIs. Both
  DOIs survive as `alternateDois`; different published DOIs and title-only
  matches never merge. `incomplete` counts only outcome-relevant path
  failures (timeouts, 429, 5xx and connection errors); a CrossRef record
  without a valid year is discarded rather than counted as a failed path.
  A known limit remains: the author-overlap check requires only one shared
  author, so distinct works with identical titles within two years could
  merge (#3780, refs #3765).
- Exit-time worker termination checks use one `/proc` invocation-marker
  scan bounded at 2 seconds instead of 100 milliseconds, avoiding false
  `termination: uncertain` results on busy hosts that blocked retry linkage.
  Rechecks retain explicit deadlines and retries. Present markers, live
  group members, unreadable post-start processes and the count bound still
  refuse confirmation; a time bound does not hide earlier uncertainty
  (#3781).
- Canonical documentation sources recover docs-only edits overwritten by
  recollection: Node 24 runtime examples for cost-optimizer,
  architecture-designer and mobile-developer, Agent Loop quickstart labels,
  and RLM deployment/multi-provider guidance without hard-coded provider
  counts, pointing to `aiwg help`. Collected and plugin copies are
  regenerated; all 228 collected pages match their sources (#2528).
- `no-attribution` reaches every deployed project. It was a kernel rule
  owned by sdlc-complete and was missing from the startup context and the
  rules index even under `aiwg use sdlc`, so assistants followed the
  harness's attribution reminder. It is now the second core rule in the
  always-installed aiwg-utils addon, delivered in every deploy mode and
  provider (`.claude/rules/core-no-attribution.md`, cursor alwaysApply, and
  the `## Core rules` startup section elsewhere). Its compact body says it
  overrides any harness or provider attribution reminder. `aiwg doctor`
  reports both core rules (#3785).

### Security

- Host-audit requests reach the existing sys-host-audit skill and Sys Host
  Profiler through plain resource/service audit descriptions and triggers.
  Without host documentation, the skill collects a baseline snapshot.
  Instructions prohibit reading or printing credentials, keys, tokens,
  environment values or private config, prohibit sudo and require bounded
  metadata probes with sensitive output redacted. Raw machine-id, dmidecode
  and disk-serial reads are removed. Runner planning and provisioning remain
  outside this slice (#3749).
- Dependency remediation #3774 is deferred: the patched msal-node line is
  reachable through `@azure/identity` 4.14.1, eligible from 2026-11-05 under
  the release-age policy. The vulnerable zod copy remains pinned by every
  `@fortemi/core` release and needs an upstream Fortemi release on zod 4.
  Neither remediation is claimed as shipped.

### Testing

- Ownership tests check recorded outputs, digests, provider counts,
  redeploy idempotence and byte-identical context. Twelve deploy comparisons
  across SDLC/marketing, use/source and Claude/Codex/Hermes match prior
  output paths and hashes apart from new receipts. File-removal work adds
  23 tests and 11 safeguard mutations; settings/hook recovery has ten
  safeguard mutations, each failing a test. Shared `beforeAll` deploys keep
  assertions unchanged: SDLC remains end to end in the default lane and the
  full marketing matrix moves to registered release-slow tests, without a
  timeout increase. The ownership file drops from 298 to 66 seconds; the
  integration commit records 868 integration, 265 release-slow and 29
  deployment passes. Command-mirror tests read the extracted declarations
  with five unchanged parity passes. Shared JSONC parser tests cover plain
  JSON, comments, comment markers inside strings, escaped quotes,
  unterminated comments, non-string input and invalid JSON (#3769).
- Query-engine extraction checks 120 byte-identical CLI/MCP output pairs
  under a fixed clock and identical suite counts. The packed kernel-pin
  parity case previously skipped under #3768 is enabled with unchanged
  assertions; a new unit regression reproduces the divergence. Compound
  discovery now asserts bound-rule inclusion and kernel activation
  (#3768, refs #2313).
- Injected clocks and synthetic remote snapshots cover freshness at four
  and six minutes, a 60-second tightening and the 300-second upper bound;
  all 11 safeguard removals fail tests. Resource fixtures use their tests'
  fixed collection clock without changing assertions (#3301).
- Resolve diagnostics tests cover unauthorized premium, unknown task class,
  conflicting role, zero host slots, JSON preservation and non-mutation
  (#3770). Termination tests confirm a 180 ms scan and retain uncertainty
  beyond 2 seconds (#3781).
- Extension-host tests under Xvfb cover canonical config create/change/delete
  with one refresh each, canonical/legacy/absent init cases and real
  activate/deactivate/reactivate cleanup. A deliberately leaked listener
  fails both lifecycle tests (#3771, #2314).
- Runner ownership inventories nested package/extension sources, package
  scripts and CI reachability through nested npm calls. Fifteen Cockpit web
  suites use their existing CI runner; the extension records its
  Electron/display/Xvfb requirement, six opt-in UAT lanes state why CI does
  not run them, and the Droid bridge script aliases CI-owned Node tests.
  Python `test_*.py` and `*_test.py` files require a lane or an explicit
  unavailable reason; the native-extension Python mutation fixture is
  recorded accordingly, without adding pytest to CI. A CI-reachable lane
  cannot also be unavailable. Synthetic trees cover missing and unavailable
  lanes; the final follow-up records 682 passes and 1,720 owned sources
  (#2317).
- Host-audit discovery fixtures cover eight audit phrasings and two unrelated
  controls; “audit host” and “host disk usage” must rank first, while looser
  phrasings retain top-three checks (#3749).
- Mission ledger fixtures cover every summary class, routed-only work,
  review without evidence and unknown execution modes. Scheduler-trace
  evidence anchors follow the split MC callers with assertions unchanged;
  the integration commit records 56 evidence passes (#3772).
- Research fixtures cover the resolve regressions, matching/contradicting
  years and restored safeguards against resolving arbitrary lone candidates
  (#3780, refs #3765).
- All 600 retained D23 cases keep identical decisions and the historical
  report reproduces exactly; margin/threshold mutations flip PROMOTE to
  HOLD, and decision/gates conformance passes. Retained D17 fixtures keep
  identical verdicts and statistics digests, with a separate test for the
  independent never-PROMOTE ceiling (#2834, #2835).
- Documentation checks report zero pending collection sections, passing
  plugin-copy/link checks and strict docsite builds without broken links;
  runtime-policy checks and a 228-page source comparison cover restored
  documentation (#2528, #2825).
- Offline estimator correction #2772 and wording-shift assessment #2872 move
  to alternates because retained TV-12 and D17-MF evidence is unavailable.
  Neither is reconstructed or approximated; both await that evidence.
- The release ownership matrix gives each full-copy deploy a 600 s bound.
  On a GitHub-hosted runner, the marketing deploy took more than the 180 s
  default-lane bound, which stopped the 2026.10.17 publish run before
  anything was published. The default lane keeps 180 s (#3769).
- `aiwg remove` round-trip tests run in the serial deployment lane, after
  they hit their spawn bound in a parallel default shard. Each real deploy
  there gets 600 s, and the lane 30 minutes, because the shared CI runner
  is several times slower than a workstation (#3769).

### Dependencies

- The VS Code extension's Mocha 12 dependency resolves serialize-javascript
  7.1.4 in the lockfile. Published 2026-10-23, it clears the seven-day
  release-age policy on 2026-10-30. The extension typechecks, compiles,
  packages and passes extension-host tests under Xvfb. This completes #3763;
  its Vite portion shipped in 2026.10.16, and GitHub Dependabot #392 is
  superseded.

## [2026.10.16] - 2026-10-30

### Added

- `aiwg doctor --resources [--json]` gives one read-only check before
  launching helper workers: measured load, available memory, memory pressure
  (PSI), free disk, running AIWG workers, resolved thresholds with their
  origins, and a `slots` verdict. This user's aiwg-worker units and distinct
  AIWG_WORKER_INVOCATION_ID markers outside them count once each; raw
  interactive codex/muse process counts are informational. `aiwg models
  resolve` carries the same verdict and refuses to render a launch at zero
  slots, naming the reason. The same command over SSH checks another host.
  Without `--group`, host resources and project-wide caps determine the
  verdict; each group's verdict is reported separately. `--group <name>`
  combines that group's slots with host slots; unknown groups are errors
  listing configured names. Workers with unambiguous group markers count in
  that group; otherwise they count against every group and the report says
  so. The orchestration guide and subagent-scoping rule direct assistants to
  check before each launch (#3744).
- `aiwg corpus review` lists expansion candidates with score components
  (`--json` supported); `accept`, `reject [--reason]` and `defer` act on one
  candidate by a full key, paper ID or documented alias, never a bare suffix.
  Actions are dry runs unless `--write` is passed. Rejection survives later
  expansions; accept/defer state survives queue merges. `accept --brief`
  emits an induction brief with title, identifiers, seed REFs and scores
  only on request; it never inducts papers or files issues. The existing
  frontier ledger is compacted atomically to the latest row per REF, and
  conflicting primary-file/sidecar seed IDs produce one warning per
  expansion. A rejection remains persisted if compaction fails, and a re-run
  converges. The research-expand skill documents the flow (#3764, refs #3735).
- Offline `aiwg doctor` reports model-wrapper enforcement per configured
  provider: pinned, inherited or global-only model and effort controls,
  placeholder/unresolved model values, and effort values checked against the
  provider catalog. Unelected or unallowlisted flagship models are warned
  about whether pinned or inherited; premium is a normal ladder tier and is
  flagged only when inherited. Text groups common explanations and warnings,
  listing individual wrappers only when their states differ. Existing JSON
  fields stay unchanged. Doctor reads settings without rewriting them and
  names provider-specific remedies, including native settings on global-only
  harnesses (#2649).

### Changed

- Getting-started tasks now lead with example prompts and the assistant's
  expected response, with commands, tables, checks and limits retained under
  "Command reference" headings. Nine guides are updated; team setup also
  includes a labelled handoff. The documentation-style rule requires a prompt or brief, a
  refinement prompt, then commands without losing approval boundaries
  (#3751).
- Ten README-linked provider quickstarts (Claude Code, Codex, Copilot,
  Cursor, Factory, Warp, Hermes, Muse, OpenClaw and Pi) put prompts before
  commands while retaining reload, scope, trust and experimental limits
  (#3752).
- Six framework guides (SDLC, forensics, research, marketing, media curator
  and key add-ons), plus the research and ops quickstarts and their canonical
  originals, open tasks with prompts or labelled handoff briefs. Research
  examples retain resolve's refusal to guess and expand's required scope and
  dry-run default (#3753).
- Everyday guides for local issues, memory, session history, customization,
  project-local setup, workspaces, messaging and dataset tasks now lead with
  prompts; canonical and collected copies remain identical. The daemon guide
  follows the same style and documents the real commands: `aiwg daemon
  task …`, `aiwg daemon chat "<message>"` and `aiwg behavior apply` replace
  unsupported forms. Nonexistent commands and flags are removed; SIGTERM's
  10-second grace period, daemon.yaml-before-daemon.json config order and
  the bundled `node:24-slim` Docker base match the runtime. Existing topology,
  capability, PTY, Mission Control, supervisor, concierge and web UI reference
  sections remain. The broken Hermes CLI-reference anchor now links to the
  provider page (#3754, refs #3758).
- `aiwg use --provider claude` clears Claude Code commit/PR attribution by
  default through the hooks installer, merging `attribution: {commit: "",
  pr: "", sessionUrl: false}` into project settings, or user settings for a
  user-scope deployment. The merge is idempotent and requires a successful
  backup. Operator non-empty commit/PR values and `sessionUrl: true` are
  preserved with warnings. `--no-attribution` opts out of this settings
  change. AIWG tracks the keys it set; removal undoes only tracked values
  that still equal its defaults. A non-object top-level `aiwg` value is
  preserved with a warning and prevents the defaults merge. A manually
  re-entered identical default cannot be distinguished on undo. Neither
  `attribution: false` nor deprecated `includeCoAuthoredBy` is written.
  Doctor checks effective user, project, local and managed attribution and
  warns when it remains enabled (#3750).
- Root AIWG.md is the single generated framework-context file across create,
  init, use and regenerate. Optional .aiwg/AIWG.md operator notes are folded
  into the root file after generated sections; fresh projects without notes
  do not create the notes file. Migration preserves unrecognised operator
  lines, strips only recognised generated sections and journals an empty
  notes file for a generated-only legacy copy. Fenced marker examples,
  quoted wrapper text, a leading BOM and lone START/END markers survive;
  generated-file signatures count only in the file head. Init preserves an
  existing unsigned root AIWG.md. Doctor, regeneration, deployment checks and
  rule delivery use the same root file. Existing OpenCode projects listing
  only WORKSPACE.md report registration drift until `aiwg regenerate`
  registers AIWG.md. Editing guidance now points to WORKSPACE.md Project
  Context or optional notes (#3762).
- `max_workers` defaults to 5, with origin `default` in resource reports,
  slots and model admission. An explicit configured value replaces that
  default, including values above 5; configured layers still combine by
  MIN. Other threshold defaults are unchanged. Post-commit index refresh
  checks memory, load and disk but is not a worker launch and ignores the
  worker cap, including when workers cannot be counted (#3744).
- The orchestration guide adds background reading: four papers on routing,
  multi-agent failures and scaling, plus two engineering posts on
  orchestrator-worker design and context. All four papers were verified
  with corpus resolve; three are already inducted and one remains outside
  the corpus. Public links use arXiv identities without numeric claims
  (#2652).
- The model-configuration guide now explains AIWG model choices through
  `aiwg use`, `aiwg models resolve` and `aiwg doctor`, and links supported
  harnesses and the wrapper enforcement matrix (#2649).
- Grok Build native session discovery, transcript reads and active-registry
  reads are experimental and off by default behind explicit opt-in. Adapter
  capabilities, CLI explanations, the provider matrix and prompt-first
  guide agree; documented CLI export remains available. The disabled native
  gate reports UNSUPPORTED_OPERATION before checking malformed locators
  (#2578).

### Fixed

- REF lookup uses exact identity throughout citation validation, densify,
  sidecar lint/repair, radar, induction audit, graph/hybrid queries, parsing,
  retrieval lab, integrity scans, network analysis, query options and shipped
  lint rules. REF-02 never matches REF-020; empty/non-REF IDs, directories
  and non-Markdown files do not match. Variable-width IDs and legacy
  uppercase suffixes are supported; suffix case remains significant and
  filename lint retains its three-digit minimum. Acquisition allocation and
  findability work past REF-999 without truncating IDs (#3742).
- Discovery provenance uses YAML scalar serialization, preserving quotes,
  backslashes, colons, comments, newlines and reserved words without
  frontmatter injection. YAML 1.1 boolean-like and date-like values stay
  strings, including the quoted discovery date. A top-level discovery block,
  including one with a trailing comment, is replaced in place; nested keys
  and all unrelated frontmatter bytes, comments and blank lines remain
  unchanged (#3743).
- `aiwg corpus resolve` paces batch requests and retries 429 rate limits
  through the shared client limiters. Deciding-source throttle/network
  failures return `deferred`, exit 4, instead of `unresolved`;
  research-acquire and induct-research treat it as retry later. Retry-After
  waits and limiter deferrals have a 30-second ceiling; beyond it the line
  is deferred. Local corpus I/O and other non-transient failures remain
  errors. Exit codes are 0 resolved, 2 ambiguous, 3 unresolved, 4 deferred,
  1 usage; batches exit with their worst line (#3765).
- Linked preprint/proceedings identifiers, including S2 externalIds and
  10.48550 arXiv DOIs, resolve as one work carrying both IDs. Shared IDs merge
  only when normalized title similarity is at least 0.5; title agreement
  alone never merges records. Title scoring respects word order; incomplete
  lookups cannot resolve short/generic titles without verified identifiers;
  records lacking a valid year are malformed. OpenReview and ACL IDs compare
  case-insensitively while retaining original spelling (#3765).
- `aiwg corpus expand --since` uses frontmatter/sidecar dates first, then
  rename-aware git first-add history, including merge-added seeds, instead
  of clone-time mtime. Files outside git fall back to mtime with a counted
  warning; shallow history is named in fallback warnings. Seeds deleted
  between loading and date resolution are skipped with a warning (#3766).
- Memory relocation refuses non-empty directories, files and symlinks,
  including dangling targets, before changing either tree or registry. An
  empty destination is replaced by rename without deleting it first; failed
  moves preserve the old root and registry and remove only empty parent
  directories created by that call. Errors name both paths (#3741).
- `aiwg update` follows aiwg.config `installed`, reporting skipped stale
  legacy-registry entries; legacy fallback applies only when `installed` is
  absent. Plain updates preserve installed keys while refreshing metadata.
  Explicit `--all` records the full expansion, as `aiwg use all` does.
  Shared alias handling preserves registry-form keys, writes without an
  installed block work, and `--dry-run` prints the plan and disagreements
  without writes even without `--skip-check` (#3767).
- `aiwg daemon` routes to tools/daemon/index.mjs through the existing script
  runner. Both tarballs include daemon, messaging, Docker-manager and
  supervisor dependencies so help and status work offline. The handler
  barrel exports daemonHandler. MCP's source-checkout allow-list also scans
  sibling modules imported by definitions.ts, keeping daemon, behavior,
  daemon-init and housekeeper callable (#3758).
- A mission cycle declaring a single file effect records intent before
  dispatch and reconciles it before replay on resume. An already-matching
  digest records completion without running the worker again; a missing file
  or unchanged pre-write digest allows one run followed by verification.
  Foreign edits, unreadable/obstructed paths, dangling symlinks and terminal
  or tombstoned effects block replay with a reason. This extends the existing
  conductor, effect ledger and file-digest verifier (#3755).
- Worker launchers reset only their own failed systemd units after durably
  recording exit status. Cleanup is bounded and logged without blocking the
  result, covers both capture paths and MCP overflow stops, and retries
  transient query failures while ownership remains. Captured nativeResult
  and nativeExecMainStatus survive cleanup when a later live query cannot
  find the unit. New split isolation modules ship in @aiwg/cli (#3757).
- Legacy `aiwg regenerate --full-inject` renders AIWG.md independently of
  the freshly written CLAUDE.md, preventing repeated runs from nesting their
  own generated blocks (#3762).

### Security

- `repo.edit` approvals bind the actor and SHA-256 of the exact tool input
  into the action descriptor and persist only their digests; successful
  receipts also record effective expiry. Authorization consumption verifies
  the persisted receipt against the pending edit and refuses changed actors
  or inputs, expired approvals, revoked/changed policies after restart, and
  legacy edit receipts without bindings. Pi native edit/write tools enforce
  this only under an enabled HITL policy; otherwise edits pass through
  without a subprocess or prompt. Missing host user identity refuses the
  gated edit with `authorization-check-unavailable`. Bash gating is
  unchanged. Pi loads policy through a shipped installed-runtime loader
  instead of importing an unshipped src file (#3756).
- Holdout collection writes a signed access/v2 first-access record before
  dispatch, using the existing host effect-ledger keyring over the timestamp,
  analysis digest and frozen-bundle digest. HeldoutFrozen sealing verifies
  the signature and key validity at access time, refusing unsigned,
  mis-signed, unknown-key and mismatched records; the access digest remains
  an additional check. Historical unsigned access/v1 records are refused at
  evaluation. Re-pinning a forged earlier timestamp no longer passes.
  D29 preparation/scoring extraction changes scorer bytes, so frozen v6-v8
  fixtures re-pin only scorerDigest and derived digests, with a field-level
  disposition; corpus, gold labels, analysis and assertions are unchanged
  (#3747, refs #3730).

### Testing

- Packed production-path checks drive the real CLI and registered MCP
  handlers for skill, agent and flow rule identity, including same-name
  components in different bundles. They compare discover, show and emitted
  rule-fetch commands. A discovered tightened-kernel-pin parity defect
  remains open as #3768: discover omits a rule that show retains. That one
  case is skipped with the issue link; production code is unchanged by this
  testing slice (#2313).
- Synthetic /proc/systemd fixtures cover resource admission, group isolation,
  counting and configurable/default worker caps; mutations of the default
  and replace-then-MIN behavior fail tests. An index-refresh regression
  covers 12 running workers (#3744).
- Research regressions use real services against temporary corpora for exact
  REF identity, production-parser YAML round trips, CLI candidate review,
  persisted rejection after compaction failure, git-date scoping and
  rate-limit/identity resolution (#3742, #3743, #3764, #3765, #3766).
- File/ledger recovery tests exercise crash-before-write, crash-after-write
  and foreign-edit resumes with a fixed clock. Approval tests reject actor,
  input, expiry and restart-policy substitutions and unavailable host identity
  (#3755, #3756).
- Signed-access tests use throwaway keys, reproduce forged-time re-pinning,
  and assert the committed shape-only signature never verifies. The fixture
  provenance manifest pins updated D29 v6-v8 digests and lists six new
  signed-access fixtures with origin, permission and sanitization metadata
  (#3747).
- Packaging checks pin the Pi policy loader and installed deploy URL, daemon
  dependency closure and offline routing. Global-install wiring asserts no
  generated .aiwg/AIWG.md in a fresh project, and a unit regression guards
  repeated legacy full-inject regeneration. Worker real-unit tests check
  cleanup only for their own units (#3756, #3758, #3762, #3757).
- The integration fix reports 145 UAT, 263 release-slow, 29 deployment and
  109 selected integration passes. Four sessions-export-packaged failures
  still require optional better-sqlite3, as on main (#3762).

### Dependencies

- Vite 6.4.4 -> 6.4.5 in Cockpit's web workspace and standalone lockfile,
  and apps/web, applying the Vite part of GitHub Dependabot #391. The commit
  records clean installs, Cockpit web build, 138 web test passes and smoke,
  and the apps/web build. A follow-up restores original Cockpit bin file modes
  accidentally changed by npm ci; no content change (#3763).
- serialize-javascript 7.1.4 for vscode-extension (GitHub Dependabot #392)
  is deferred to the next release. It did not clear the seven-day release-age
  policy when the dependency update was prepared; the policy was not
  overridden (#3763).

## [2026.10.15] - 2026-10-29

### Added

- `aiwg corpus resolve "<title | URL | arXiv ID | DOI | bibliography line>"`
  (or `--from-file`, one reference per line) finds the paper a partial
  reference means, and refuses to guess:
  - IDs first: every arXiv form (abs/pdf/html URLs, 4- and 5-digit and
    old-style IDs, vN recorded, 10.48550 DOIs), DOI URLs, OpenReview, ACL
    Anthology and Semantic Scholar IDs.
  - Title fallback: S2 title match, an arXiv ti: query with hyphens and
    operators normalized, and CrossRef query.bibliographic.
  - Resolved only when the top score is >= 0.92 and leads by >= 0.05;
    0.6-0.92 or close candidates are ambiguous and all are listed; below
    0.6 is unresolved. A title mismatch is a finding, never an overwrite.
  - Every result lists paths_tried; all-sources-failed is unresolved with
    incomplete: true. Reports whether the work is already in the corpus by
    arXiv ID, DOI or normalized title (both arxiv: and arxiv_id: keys).
  - Exit codes: 0 resolved, 2 ambiguous, 3 unresolved; a batch exits with
    its worst line; usage errors exit 1.
  - research-acquire and induct-research route non-ID input through it and
    stop on ambiguous or unresolved.
  - src/research/identity.ts holds the shared ID and title normalization
    that corpus expand reuses (#3736).
- `aiwg corpus expand --seeds REF-… | --since YYYY-MM-DD | --all` asks
  Semantic Scholar's Recommendations API for papers similar to each seed
  REF and builds a ranked candidate queue. It never inducts papers or
  files issues:
  - Seeds: REFs with an arXiv ID or DOI, from `arxiv:` or `arxiv_id:`
    frontmatter or an arXiv URL in the body, through the shared identity
    module from `corpus resolve`.
  - Dry run by default; only --write touches the frontier ledger, the
    candidate queue, the report and the rejected list, under the artifact
    root.
  - A throttled or failed seed is recorded and retried next run, never
    marked explored. An immediate re-run makes zero requests;
    --reexplore-after re-checks old seeds; --max-seeds makes a first pass
    over a large corpus resumable.
  - Candidates are deduplicated against the corpus (any ID or normalized
    title), the queue and the rejected list, then ranked by convergence
    (how many seeds recommended them), then recency. Score components are
    stored. --overlap is optional and off by default.
  - A scope flag is required, so a bare call never scans a whole corpus.
  - Exit codes: 0 complete, 3 incomplete (retryable), 1 usage or storage
    error.
  - New `s2-recommendation` discovery surface and a `research-expand`
    skill, found by `aiwg discover "find papers similar to the corpus"`
    (#3735).
- Gate holdout sealing now verifies the HeldoutFrozen record before sealing
  holdout inputs. The new entry points (src/gates/heldout.ts:
  sealGateHoldoutFromFrozen, evaluateGatesFromHeldoutFrozen):
  - verify the frozen bundle digest against its content;
  - verify the analysis against the bundle's studyAnalysisDigest and take
    the gate binding from inside it;
  - require the first-access record to match an independently retained host
    pin, and to belong to the same analysis.
  - An edited bundle, a wrong binding, or a forged or mismatched access
    record is refused. D29 v8 builds its holdout inputs through it.
  - Frozen demo fixtures: the v6, v7 and v8 synthetic demos were re-frozen
    through the existing prepare and dry-run path to the new scorer digest.
    Only the scorer pin and the digests derived from it changed; corpus,
    gold, labels and analysis are unchanged, and the disposition is recorded
    alongside the scorer pin. The exact-match test that the scorer pin equals
    the current scorer bytes is kept, and the extracted d29-gates and
    d29-provenance modules are pinned through checked digests in d29.mjs
    (#3730, refs #2319).

### Changed

- AGENTS.md is now a short hook instead of a rulebook. It points to
  WORKSPACE.md and AIWG.md, keeps the compact core rules inline, and carries
  one line naming each harness's AIWG rules location. The remaining kernel,
  summary and path rules now live in each tool's own rules location: native
  rule loaders for Claude, Cursor, Grok Build, Windsurf and OpenCode, and a
  rules folder each assistant is told to read for Codex, Muse, Hermes and the
  others; on those harnesses the hook tells the agent to read the rules, as no
  automatic loader exists. Everything outside the AIWG blocks stays owned by
  the user, and redeploys are byte-identical. Hermes no longer carries the
  legacy CRITICAL directives beside the core block; OpenCode's registered
  instructions keep AIWG.md; a fresh `aiwg regenerate` injects the core rules;
  CLAUDE.md skips them once .claude/rules carries them natively; and a
  removed provider's hook line is cleaned up on the next deploy. This
  repository's AGENTS.md drops from 20 KB to 2.5 KB, and `lint:context-sizes`
  now runs in CI (#3740, refs #2631).
- The orchestration guide and both worker-dispatch getting-started pages now
  open each task section with an example prompt and what the assistant does in
  response. The guide gains a "Prompting for good results" section and a
  conductor-to-worker brief example; commands, defaults and limits are
  unchanged under "Command reference" headings (#3739).
- The skills budget guide and the Claude context budget note now name three
  separate budgets and the check that measures each one: startup skill
  listing, bridge bytes (8 KiB per file), and runtime reattachment. The
  guard's report says it measures bridge files per file. No ceiling changes
  (#2631).
- sealGateHoldout no longer appears in the public gates API
  (src/gates/index.ts). Code outside src/gates seals through
  sealGateHoldoutFromFrozen, pinned by test; the function stays in
  evaluate.ts for the gates internals and the conformance tests. The D29
  re-freeze note now says exactly what the scorer pin covers: d29.mjs plus
  the two modules extracted from it (#3730).
- vscode-extension dependency updates: fast-uri 3.1.9, undici 7.30.1,
  qs 6.16.1. serialize-javascript 7.1.4 and qs 6.17 are newer than the
  release-age gate allows and are left for a later update (#3738).

### Fixed

- Worker qualification no longer keeps approvals for deleted worktrees
  forever. Writing the store drops entries whose workspace directory no
  longer exists (ENOENT/ENOTDIR only; other filesystem errors keep the
  entry), live approvals are never evicted, and the "store is full" error
  names the removal command. `aiwg doctor --probe-workers --list-approvals
  [--json]` lists approvals; `--forget-approval <workspace> [--cli <name>]
  --yes` removes them under the store lock. Store I/O moved to
  src/models/worker-installation-store.mjs, shared by qualification and
  management (#3746).
- Provider wrappers now emit only each provider's native model and effort
  fields. Portable effort aliases no longer leak into deployed metadata next
  to the resolved native field, and a raw `model:` key no longer survives on
  providers with no model control (Warp, OpenClaw). Explicit pins are still
  written wherever the provider supports a model control, and Grok Build
  keeps its gated configured selector (#2321, refs #2577).
- `aiwg corpus resolve` and `aiwg corpus expand` keep --json output valid on
  every exit path: usage and storage errors print a JSON error envelope and
  --help prints JSON help under --json. resolve also rejects a repeated flag
  with exit 1 before any request (#2322).
- Eleven broken shipped plugin links are repaired at their canonical source
  and the plugin copies regenerated. Old local-share paths now use
  $AIWG_ROOT/docs links, which the packager publishes as repository URLs and
  fails when the target doc does not exist. The known-offenders fixture is
  empty, and ci.yml runs lint:plugin-links, lint:claude-context and
  lint:context-firewall after build:cli (#3745).
- corpus resolve never resolves past a failed ID or a same-title twin. An
  explicit ID that no ID lookup verifies caps the status at ambiguous or
  unresolved with an identifier_unresolved finding; records merge only on a
  shared identifier; a bare 40-hex string counts as an S2 ID only with a
  prefix or S2 URL; a 4-digit number in a title is not taken as the year
  without a citation cue (#3736).
- Research HTTP clients keep each client's API base path: leading-slash
  paths resolve under the full configured base instead of the origin, every
  attempt including retries takes a rate-limiter token, Semantic Scholar
  sends S2_API_KEY as x-api-key and paces unauthenticated use at one request
  per second, and the graph and recommendations namespaces are addressable
  (#3737, refs #2325).

### Security

- @hono/node-server 2.0.11 -> 2.1.5 in the root, packages/cli, both
  droid-bridge lockfiles, and the feature-install pin. 2.1.3 fixes
  GHSA-rmxm-3fg6-px4f (serveStatic decoded paths twice); 2.1.5 serves static
  files for GET and HEAD only. `aiwg serve` mounts serveStatic for dashboard
  assets. New serve tests cover GET/HEAD assets, refused methods, encoded and
  double-encoded paths, protected-prefix middleware, and API and WebSocket
  routes (#3738).

### Testing and CI

- Two default-lane tests keep working on a long TMPDIR and a busy host: the
  agent-skills-import special-file case builds its Unix socket under a short
  temporary parent, and cli-package-closure carries an explicit 120 s timeout
  with unchanged assertions (#3748).
- An interrupted corpus expand resumes without losing or repeating work:
  finished seeds are kept and resumed after, the in-flight seed is retried,
  candidates are not duplicated, committed rows survive a torn queue write,
  and a malformed JSONL line is refused with its path and line (#2320).
- The wrapper format and packed corpus resolve now fail main CI, not just the
  cut: model-wrapper-translations checks the deployed Factory inline-tools
  format and Worker boundaries on every main run (the lost droid format from
  #3734 is its negative control), cli-package-closure pins the five
  corpus-resolve modules, and tools-packed-relative-imports loads
  `aiwg corpus` help offline from both tarballs (#2326).
- Effect restarts reconcile to one effect and replay cannot revive a revoked
  approval: crash recovery applies exactly one effect with a continuous
  checkpoint chain, idempotency keys deduplicate or refuse conflicts, and
  persisted deny, revoke and expiry stay authoritative over replayed approval
  receipts (#2323).
- lint:test-registration now checks that each `lint:*`, `test:*` and `check:*`
  npm script runs in at least one main workflow job or is listed with an owner
  and a reason: 47 ran in main CI and 31 were exempt, with four `unwired`.
  This release wires all four: lint:plugin-links, lint:claude-context and
  lint:context-firewall (#3745) and lint:context-sizes (#3740). The
  workflow parser is shared from tools/testing/workflow-commands.mjs (#2317).
- A workflow oracle fails when a step that needs the build runs before it,
  following npm aliases against the one reviewable consumer list in
  ci/build-required-commands.json; a fixture of the pre-fix order that broke
  main after 2026.10.14 produces both violations (#2318, refs #3732).
- Offline sessions-export negatives cover a generic-interchange round trip, a
  torn shard write that leaves no shard or receipt with a succeeding re-run,
  and an unsupported plan schema version refused before any output exists
  (#2567).

## [2026.10.14] - 2026-10-28

### Added

- Workflows now use project HITL authorization:
  - `aiwg config authorization check --action-file <file> --target <repo>`
    runs the resolver on a host-built action descriptor. Only for
    auto-authorized does it write a signed receipt and let the workflow
    continue without a prompt.
  - address-issues, issue-create, the agent-loop skills and the
    provider-adapter confirmation hooks build that descriptor from the real
    pending effects.
  - Escalate keeps the prompt, deny keeps the refusal, and platform prompts
    are never bypassed. Issue text and model output never count as approval
    (#3720, completing #2655).
- Explorer and verifier wrapper agents (`aiwg-model-explorer`,
  `aiwg-model-verifier`) for read-only work:
  - Both return a condensed criterion / evidence / verdict.
  - All 12 wrapper-capable providers deploy them.
  - Neither wrapper resolves to flagship unless you elect it.
  - A reusable brief template ships as `templates/subagent-brief.md` (#2647).
- Wrapper tier enforcement:
  - Wrappers pin their catalog tier and a supported effort wherever the
    provider can pin.
  - Cursor's `auto` efficiency fallback becomes a concrete pin.
  - The deploy report says whether each provider's tier enforcement is
    pinned, inherited or global-only (#2649).
- One orchestration guide (`docs/orchestration/guide.md`) covers:
  - handing work to helper CLIs;
  - choosing a wrapper;
  - bounded briefs;
  - cross-family acceptance review;
  - approvals;
  - the provider tier matrix (#2652).
- A synced skill can no longer silently shadow a managed skill with the same
  name:
  - Precedence is fixed: project, then user/operator, then synced, then
    imported, then packaged AIWG.
  - Deploy blocks a lower-precedence collision instead of overwriting it.
  - Operator files are never overwritten (#2631).
- Packaged-CLI tests cover the offline session-to-Fortemi journey (import,
  select, export, verify, recover), plus missing-attachment, digest-drift and
  existing-output failures (#2567).

### Changed

- The qualification release record, the ensemble contract and context pruning
  share one upstream-ceiling gate. An upstream HOLD or ROLLBACK caps the
  report decision, and the findings name the cap. Existing reports keep
  identical decisions (#2838).
- @aiwg/cli packaging reads one tool list, from `packages/cli/package.json`. A
  new import-closure check fails when a shipped module imports a file the
  package omits, and names the module and the list it is missing from (#2326).

### Fixed

- Project-local addons that declare `pi`, `hermes` or any other registered
  provider are accepted. An unknown platform key is an error that names the
  key (#3724).
- A project-local deploy now counts summary-activated rules that did deploy
  (#3725).
- The codex deploy copies a skill's whole folder, not only the files SKILL.md
  names (#3726).
- A skill asset reference followed by sentence punctuation no longer breaks
  the bundle deploy (#3727).
- `aiwg doctor --project-local` rejects a rule summary over 240 characters,
  as delivery does. `aiwg use` prints the actual reason, naming the file and
  the limit (#3728).

### Testing and CI

- CI runs Cockpit's UI and smoke suites. Test registration fails when an
  `apps/*` test script runs in no CI job, unless it has a reasoned opt-out
  (#3729).
- The eval and Droid suites run in the Node lane. Registration also detects
  addon, tool and inline test files (#2317).
- The testing gates' own tests now reject broken gate logic; 16 of 16
  mutations are caught. A configured lane that finds zero files fails. The
  orchestration coverage gate measures only changed lines (#2318).
- Conformance oracles are tightened for pack registries, the delegation
  review gate, worker contracts and mission-protocol compatibility; 18 of 18
  mutations are caught (#2319).
- Launcher and scheduler lifecycle tests wait on observable process state
  instead of timers. They passed 10 runs in a row under CPU load (#2323).

## [2026.10.12] - 2026-10-28

### Added

- `aiwg sessions tail` follows a live session read-only, with `--follow` (new
  events appear within 2 s), `--latest` and an optional `--import`. Providers
  without a native stream report `UNSUPPORTED_PROVIDER` (#3228).
- Native session discovery for Grok Build (`--grok-root`, read from
  `chat_history.jsonl`) and Hermes (`--hermes-root`, through a read-only
  `state.db` snapshot). `sessions sources` reports a provider as discoverable
  only when native discovery is wired (#3229).
- `aiwg sessions import --from-dir` batch-imports an intake folder of Claude
  admin exports idempotently, with per-file receipts. A walkthrough covers the
  whole path from export to Fortemi shard (#3168).
- Bounded project HITL authorization:
  - `authorization.hitl` profiles, with a preview, inspect, validate, enable
    and revoke commands under `aiwg config authorization`.
  - Signed decision receipts.
  - Secrets, destructive, production and policy-override actions can never be
    preauthorized.
  - Workflow wiring follows in #3720 (#2655).
- `aiwg models resolve` accepts tightening-only per-task limits: `--max-attempts`,
  `--timeout-ms`, `--max-output-tokens` and `--max-usd`. A looser value is
  refused with `OG_POLICY_RELAXATION` (#3701).
- Flagship model tier:
  - The model catalog is refreshed with verified current models: Claude
    Fable 5.1, Opus 5.5, Sonnet 5.5 and Haiku 5.5; Codex Astra, Sol, Terra and
    Luna.
  - Tier order now matches capability order.
  - `flagship` is used only when you explicitly elect it; `max-quality` remains
    an alias.
  - Framework model defaults follow the catalog (#2643).
- Worker acceptance and review:
  - Delegation briefs can carry an uncertainty policy, must-not-regress checks
    and a verification oracle.
  - Final acceptance requires a review of the exact PR head by a different
    model family.
  - A findings ledger (A, B and C classes) and a rounds-to-clean count are
    recorded (#3167).
- Rules can declare `enforcedBy` gate references, and `aiwg gates coverage`
  lists each rule's enforcing gates (#2839).
- A gate-pack authoring guide, and a shipped `aiwg:dev/ci-flake` pack that now
  drives the integration flake gate (#2840).
- Issue audits page through large backlogs with a bounded cursor, hydrate only
  selected issues, resume from a checkpoint without duplicates, and report
  coverage (#2211).
- The aiwg-pr workflow checks that a branch is synced with main before
  readiness (`tools/git/pr-base-sync.sh`), and readiness records the head and
  main SHAs (#2654).
- CI checks that session-export shards import into a pinned Fortemi consumer
  (#2570).

### Changed

- One shared PROMOTE/HOLD/ROLLBACK lattice replaces the duplicated decision
  formulas. Reports can no longer claim a better decision than any of their
  components (#2829).
- `aiwg storage migrate` runs through the migration protocol. Resume recopies
  changed paths, deletes propagate only when authorized, and the receipt gives
  a reason for every path (#3702).
- Claude skill frontmatter such as `context: fork` round-trips through deploy.
  Portable validation stays strict, and the other providers warn about each
  field they drop (#3703).

### Fixed

- A bound rule in a project-local bundle can target an agent in the same
  bundle, with or without a project index (#3700, GitHub jmagly/aiwg#373).
- Deploying to Grok Bot at project scope no longer crashes or records phantom
  artifact counts (#3648).
- `aiwg doctor` scans every configured provider, including pi, omp,
  antigravity and deepseek-harness. A failed explicit `--qualify` exits nonzero
  (#3649, #3690).
- Two flaky tests are fixed: the index no-op test now checks the work done
  instead of timing, and the scoped-recovery tests wait for real process
  reaping (#3705, #3712).
- The orchestration changed-code coverage gate now measures changed lines, not
  whole changed files, as #3641 specified. The Fortemi session receipt pins only
  the shard producer files.

## [2026.10.11] - 2026-10-28

### Added

- Grok Bot conversations are account-scoped, so they now import once into a
  host catalog. Workspace catalogs hold references instead of copies. Workspace
  list, search and analytics read through those references, and aggregates
  count each conversation once. Existing copied rows stay readable (#3232).
- Tool-output images (Codex `view_image`, generated base64 images) are stored
  once per catalog by content hash instead of inline in event text. Repeated
  multi-MB images no longer bloat the catalog or reach search (#3265).
- New orchestration conformance gates: crash-safe admission across two
  processes, managed-path overhead within the NFR-OG-001 bound, changed-code
  coverage thresholds for orchestration validators and adapters, and an
  inventory of every Must requirement. 126 Musts remain on a reviewed
  allowlist, and any new unmapped Must fails the lint (#3641).
- Every orchestrated worker gets the AIWG bootstrap:
  - Worker worktrees deploy all configured providers in one pass.
  - Muse launches with `--trust-workspace`.
  - `--launch-worker` and MCP `worker-invoke` refuse to start a worker that has
    no AIWG context, with `OG_WORKER_CONTEXT_UNAVAILABLE` and a remedy (#3685).

### Fixed

- A signing failure after npm publish is now recoverable:
  - The cockpit tarball is reproducible.
  - All three tarballs are retained.
  - Recovery verifies and reuses the published registry bytes instead of
    rebuilding.
  - Signing retries its OIDC token fetch (#3632).
- Clean-install findings:
  - Doctor probes the running launcher instead of `aiwg` on PATH.
  - A fresh `aiwg use` no longer reports its own default delivery settings as
    a legacy permission source.
  - The first deploy adds the runtime `.gitignore` patterns (#3635).
- Every provider declares an explicit session credential allowlist backed by
  evidence. Windsurf and Grok Bot stay coverage-only (#3624).
- MCP worker overflow is handled correctly:
  - Partial frames are no longer copied quadratically, so the
    degraded-overflow path stays fast under load (#3626).
  - A worker that wrote exactly one byte over the frame cap and then went idle
    is now stopped. Under systemd isolation the stop sends SIGKILL to the
    unit's whole cgroup. In degraded isolation the worker's birth identity is
    pinned, so it can still be signalled after it is reparented (#3691).
- The launcher tells escaped descendants apart from unrelated hardened
  (non-dumpable) processes. A parallel Codex worker no longer makes
  termination unknown and blocks retries and verification (#3674).
- Tests:
  - The multi-graph test no longer treats empty scaffolded SDLC folders as a
    project corpus (#3696).
  - Two process-event races in tests are fixed: the locker stderr drain and
    the timeout termination sample (#3709).
- Dependencies: fast-uri 3.1.9 and ip-address 10.7.5 (GitHub
  jmagly/aiwg#375).
- The stable publish's retained-artifact check now requests the artifact archive
  with the media type GitHub accepts. The first publish attempt failed with
  HTTP 415 before anything was published (#3716).
- The changed-code coverage gate grades only source files (test fixtures are
  excluded), and worker-context coverage meets the 90/85 thresholds.

## [2026.10.10] - 2026-10-27

### Added

- Worker groups support constrained templates and project role aliases without
  widening policy ceilings (#2925, #3651).
- Reviewed worker-policy proposals atomically update config and models, reject
  stale approvals and recover interrupted changes (#2928, #3673).
- Scheduler diagnostics identify starved groups/runs and blocking causes;
  admission ordering stays unchanged (#2926, #3639).
- Optional OpenTelemetry worker spans omit content and unknown usage; local-only
  work cannot export (#2929, #3642).
- Ralph records continuation/fresh-attempt reasons and shares parent budgets
  and deadlines across retries (#2927, #3647).
- Warp receives invocation-bound workspace briefs with collision protection;
  final extraction remains unavailable (#2905, #3650).

### Changed

- Release announcements follow plain, user-focused writing guidance (#3629).

### Fixed

#### EVAL-OG-01 orchestration fixes

- Worker handoffs tolerate PATH changes while pinning executables, explain
  missing run-directory parents and accommodate larger verification trees.
  **Upgrade:** requalify existing approvals (#2918, #3654).
- Local-only input paths generate conductor read refusals; these remain
  explicit-reference guards, not an OS sandbox (#3656, #3666).
- Codex captures prose separately, preserving structured worker finals
  (#3657, #3667).
- Trusted verification, simpler retry linkage and persistent MCP serving
  unblock conductor handoffs (#3658, #3672).
- CLI reports finish writing before exit, preventing truncated JSON
  (#3664, #3665).
- Worker finals validate against `workerClaims` and rehash artifacts;
  invalid schemas or digests fail (#3675, #3686).
- Conductor guards refuse protected-path globs and recursive ancestor reads
  (#3676, #3679).
- MCP resolution excludes unsupported native-sandbox groups and reports
  redacted contract pointers (#3678, #3680).

#### Other fixes

- Unknown deployment targets clean up auto-created configuration (#3634).
- Copilot wrapper verification recognizes `.agent.md` (#2935, #3637).
- Readiness findings identify config files, keys and affected workers
  (#2894, #3644).
- Ollama direct workers receive model-bound briefs through stdin (#2899, #3640).
- Rule lint resolves canonical bindings without a discovery index (#3643, #3655).
- Threat assessment distinguishes clause-scoped credential prohibitions from
  requests (#3636, #3659).
- Systemd sandbox probes use each CLI's mechanism, avoiding false AppArmor
  failures (#3663, #3681).
- Addon deployment records every resolved provider (#3661, #3683).
- Deployed guidance uses reachable on-demand pointers (#3662, #3684).

### Testing and CI

- Slow deployment tests gain a release lane; shards balance recorded durations
  (#3630, #3633).
- Orchestration packs require asserted coverage and add synthetic timing checks
  (#2886, #3638).
- Scheduler evidence, telemetry provenance and Muse registration assertions
  match their contracts (#3645, #3646).
- Tests isolate homes/corpora and synchronize TERM readiness
  (#3652, #3653, #3660, #3670, #3671, #3677).
- Packaging fetches are bounded with actionable diagnostics (#3668, #3669).
- Doctor fixtures supply fake bwrap independently of the host (#3682).

## [2026.10.9] - 2026-10-26

### Added

- Standard protected release bearer sources for `aiwg discover`, `show`,
  `resource-versions` and `use`: `--resource-token-interactive`,
  `--resource-token-stdin`, `--resource-token-file <path>`,
  `--resource-token-store <name>` and `--resource-token-env <NAME>`. When several
  are supplied, that order applies. Explicit sources precede the existing
  optional file, environment and auth-store lookup; only the interactive flag
  prompts. `use` applies the bearer to signed release receipt lookup.
  Public/offline behavior stays unchanged when no source is selected (#3079 slice 4a, #3622).
- Daemon startup and reload resolve `ENV_NAME`, `file:ABSOLUTE_PATH` and
  `store:NAME` through the existing loader, without saving secret bytes or
  prompting. Web authentication uses `interface.web.token_ref`; Telegram and
  Discord use `botToken_ref` (alias `token_ref`); Slack uses `botToken_ref` and
  `webhookUrl_ref`. The existing `webhook.secret_env` accepts the same sources,
  and existing `${ENV_NAME}` templates still resolve. `daemon-init` writes
  references only. **Limitation:** the webhook secret resolves, but the daemon
  has no inbound webhook listener yet (#3079 slice 4b, #3623).
- Logseq's `apiTokenEnv` selector accepts an environment name, private-file
  locator or named OS-store entry; omitted selection retains `LOGSEQ_API_TOKEN`.
  With `useApi: false`, no credential is read. Missing default input still warns
  and keeps filesystem writes; an explicit missing source fails when API use
  is enabled (#3079 slice 4c, #3625).
- PostgreSQL `connectionStringEnv` and PostgREST `authorizationEnv` now accept
  `file:ABSOLUTE_PATH` and `store:NAME` alongside environment names. PostgreSQL
  keeps the `AIWG_POSTGRES_URL` default; omitted PostgREST authorization stays
  unauthenticated. The selected PostgREST value supplies the whole Authorization
  header, including any `Bearer ` prefix. No backend prompts or reads stdin;
  missing selected sources fail without fallback (#3079, #3620, #3627).

### Changed

- **Sensitive-value work complete:** #3079, one consistent way to supply
  sensitive values, is complete with this release. The final slices cover
  resource access, daemon/messaging, storage, UHP profile validation and
  diagnostic disclosure; documented provider-recipient exceptions and
  developer-only live tooling retain their existing contracts
  (#3079, #3622, #3623, #3625, #3627).
- **Deprecation and upgrade note:** daemon literal config secrets and legacy
  environment input still work. Literals warn once per config instance without
  printing values and are not migrated. Prefer the recipient's `*_ref` field
  (or existing `webhook.secret_env`); explicit references take precedence and
  invalid selected input fails startup. An unset legacy webhook environment
  variable stays optional. Without a web token, authentication
  remains disabled; configure one deliberately (#3079, #3623).
- Storage reference benchmarks were requalified locally on disposable loopback
  containers with the pinned image digests and Node 24.22.1. The claims gate
  also accepts a documented detached reference run bound to branch `HEAD`, a
  public base commit, the exact modified sources within the claim scope and
  their source digest; main evidence still comes from main.
  `node tools/benchmarks/verify-storage-claims.mjs --import-server-run` imports
  emitted reports and Vitest results into the existing evidence format.
  These are reference-host envelopes, not production certification; the
  PostgREST authenticated-RLS case remains skipped without a JWT authority
  (#3620, #3627).

### Fixed

- The SessionStart hook retries late nonblocking stdin for up to 5 seconds
  instead of treating `EAGAIN` as absent input and silently dropping the
  decision-offload compact anchor. EOF, size bounds and invalid JSON behavior
  are unchanged; the bundled hook copy is updated too (#3621).
- `aiwg diagnose --include-secrets` emits a value-free stderr warning, including
  with `--stdout`, and help explains that output contains secrets and needs
  review before sharing. Default sanitization is unchanged
  (#3079 slice 4d, #3625).

### Security

- `aiwg use` withholds the resource bearer environment variables from deploy
  scripts. Resource requests and streamed errors redact reflected bearer
  values; `AIWG_RESOURCE_TOKEN_FILE` now uses the shared private-file validator.
  **Upgrade note:** replace linked or exposed bearer files with private,
  user-owned, regular single-link files. Shared file validation refuses Windows
  file input until native ACL validation is available; use stdin or the store
  where supported (#3079, #3622).
- Daemon agent, chat, maintenance and npm-watcher children no longer inherit
  daemon secret names or resolved values; provider and npm configuration remain
  available. Each web/messaging recipient receives its own resolved config,
  and adapter errors and config parse failures avoid echoing credentials
  (#3079, #3623).
- Fortemi transport errors, logs and results redact registry header/environment
  credentials, including legacy literal headers. Credential-bearing stdio
  transports privately drain stderr and refuse Node child-process debug logging
  before spawn. **Upgrade note:** UHP profiles reject extra inline credential
  locator fields; keep only `credential.source: env` and `credential.name`.
  UHP remains environment-reference-only (#3079 slices 4c–4d, #3625).
- PostgreSQL driver failures and decoded PostgREST HTTP errors and logs no
  longer expose connection strings, passwords or authorization values. The
  credential-source changes ship with requalified reference evidence;
  TLS policy and storage routing are unchanged (#3079, #3620, #3627).

## [2026.10.8] - 2026-10-26

### Added

- Per-value secret sources for `aiwg mcp add` and `mcp update` through the
  existing repeatable `--env-from KEY=SOURCE` and `--header-env HEADER=SOURCE`:
  bare environment names, `file:ABSOLUTE_PATH`, `store:NAME`,
  `stdin:STORE_NAME` and `interactive:STORE_NAME`. Durable sources resolve only
  when AIWG's runtime client connects; registration saves locators only.
  Explicit stdin/interactive sources save through the existing OS store and
  persist `store:STORE_NAME`; at most one value per invocation can use stdin,
  and only `interactive:` prompts (#3079 slice 3a, #3615).
- `aiwg cost-report --key <ref> --key-store <name>` and per-entry `key_store`
  references in fleet YAML, using the existing native secret store. Without a
  store selector, named environment variables and private key files retain
  their lookup order. A failed selected reference never falls back to another
  entry's credential; responses and errors redact keys (#3079 slice 3b, #3612).
- Optional preexisting bearer input for `aiwg local-executor serve` through
  `--token-interactive`, `--token-stdin`, `--token-file`, `--token-store` and
  `--token-env`. **Compatibility:** no-source execution retains
  `AIWG_EXECUTOR_TOKEN`, restart cache and registration-issued token behavior;
  terminal entry requires the explicit interactive flag (#3079, #3612).
- `aiwg decision rotate` archives older call-ledger records beneath
  `archive/decision/` in the resolved artifact root. **Retention and upgrade
  note:** the default keeps the last 90 days; `--keep-last <Nd|N>` selects a
  duration or positive record count, and archiving everything requires `--all`.
  `--to` must name a `.jsonl` file in that archive directory. `decision history`
  and `decision stats` read the live ledger by default; use `--include-archives`
  to include rotated records, still offline. Rotation is explicit, not scheduled
  automatically (#3058, #3613).

### Changed

- **Deprecation and upgrade note:** secret-looking literal `mcp add/update`
  `--env` or `--headers` values still work but emit one value-free stderr
  warning per invocation. Existing literal registry entries load unchanged,
  with no automatic migration. Move secrets to env/header references;
  `--args` remains literal and exposes values in argv and saved config
  (#3079, #3615).
- **Behavior and upgrade note:** native provider/profile config writers,
  including Codex, OMP and Grok Build, refuse `file:` and `store:` MCP locators
  before writing because those clients cannot call AIWG's resolver. Use bare
  environment-name references for native injection, installation and sessions;
  file/store references are supported by AIWG's registry-backed Fortemi runtime
  client for stdio, HTTP and SSE (#3079, #3615).
- Grok Build source-contract review advances the reviewed public commit to
  `2bdd1d6` (`SOURCE_REV 559751fd`), dated 2026-10-26. **Behavior change:** model
  discovery withholds config-derived aliases and reports unresolved when
  external auth and a custom models endpoint are combined, including across
  active config layers or environment settings. It never runs the auth command
  or queries the endpoint. The provider stays experimental and the released
  qualification binary stays 1.0.38; this source review is not new live
  qualification or binary build provenance (#3609, #3611).

### Fixed

- Decision ledger appends, rotation and readers share a cross-process directory
  lock with dead-owner recovery and a bounded wait. Rotation writes private
  archive/replacement files exclusively and renames the replacement under that
  lock, preserving concurrent appends. Malformed lines retain their exact bytes
  and stay in the live ledger unless `--all` is selected. Recording trouble
  warns without failing the decision result (#3058, #3613).
- Sandbox credential-loader remediation points installed users to `aiwg doctor`.
  The Grok Build qualification page links to the repository copy of its provider
  profile, fixing a strict-link failure caused by the public site's audience
  exclusions (#3079, #3609, #3614).
- The offline decision-offload report test clears and restores the host's
  `AIWG_DECISION_ENABLED`, so an enabled workstation cannot override its
  disabled-project fixture. Product enablement behavior is unchanged (#3616).
- Shared-host admission reads no longer fail when another process atomically
  replaces the host authority snapshot after the reader opened it. The durable
  read check now refuses only extra hard links, not the zero link count of a
  replaced file; mode, owner, regular-file and size checks are unchanged
  (#3618).

### Security

- Sandbox management bearer files use the shared private-file validator;
  `AIWG_SANDBOX_MANAGEMENT_TOKEN_STORE` selects an OS-store entry instead.
  Files must be regular, user-owned, single-link, non-symlink and inaccessible
  to group/others. Local-executor restart credentials use the same validation
  in a private cache (0600 file, 0700 directory), and token values stay out of
  events and registration errors. Windows cache persistence fails closed until
  native ACL validation is available (#3079, #3612).
- **Behavior and upgrade note:** Jev runtime now reads
  `~/.config/aiwg/credentials/jev.json` through the shared descriptor validator.
  A symlinked or hard-linked file is refused, as are exposed, unowned or
  nonregular files. Replace linked records with a private regular single-link
  file. The record format, directory checks and `JEV_API_KEY`, then
  `AIWG_DECISION_JEV_API_KEY`, then credential-file precedence remain unchanged;
  runtime lookup does not prompt (#3079, #3612).
- Fortemi resolves MCP file/store references at connection time and redacts
  resolved values from errors and results. Recipient stderr is drained
  privately, and stdio connections with resolved credentials refuse Node
  child-process debug logging before spawn. Missing/invalid selected sources
  fail without fallback; a store entry saved before a later registration failure
  remains in the store (#3079, #3615).

## [2026.10.7] - 2026-10-26

### Added

- Standard sensitive-value input for MCP profile login, Jev setup, auth secret
  storage and guided setup/apply: masked terminal entry, explicit stdin,
  private file, named OS-store entry and named environment variable, in that
  preference order. `aiwg auth secret set|delete` manages named raw values
  separately from OAuth credentials. Setup plans retain references and resolve
  their bytes only at apply (#3079 slice 1, #3597).
- Saved Jev capture reuse in the paired benchmark collector with
  `--jev-capture <capture>`. Schema, dataset digest, split and exact pass count
  must match before any provider call; only the new baseline calls and spend
  count against the new run's bounds. Original Jev observations and costs remain
  available to the analyzer (#3291, #3592).
- OpenRouter paired benchmark baselines through
  `--baseline-provider openai|openrouter`, with strict decision JSON, no tools
  and mapped usage. OpenRouter's reported `usage.cost` takes precedence for
  spend accounting; sourced baseline price files remain supported. **Upgrade
  note:** `openai` remains the default; select `openrouter` explicitly and supply
  `OPENROUTER_API_KEY` in the caller environment (#3291, #3603).
- Release comparison fixture preparation from cached published packages, local
  RC tarballs or built trees, sharing the same project template. Reports add
  structural deltas for fetched rules/skills, tool calls and tokens, list
  regressions first and include suspected causes. Judge/subject separation uses
  observed model telemetry, and report output must use the configured artifact
  store (#3298, #3601).
- OpenRouter transport for the Claude release-comparison adapter, selected by
  `AIWG_RELEASE_CLAUDE_TRANSPORT=openrouter`, with matching model telemetry.
  `--max-usd`, `--max-calls` and sourced `--price-file` accounting reserve each
  comparison pair, stop before projected spend exceeds 80% of the USD cap and
  record per-call spend and `stop_reason`. Early stops cannot pass; an in-flight
  request still requires a provider-side spending limit for an invoice ceiling.
  The evidence verifier checks the new accounting against the trusted plan and
  continues to accept legacy reports (#3298, #3604).
- Knowledge Shard 2.2.0 full-v1 consumer support for nullable
  `embedding_sets.query_template`, `embedding_sets.vector_source` and
  `embedding_configs.provider_dimension`, preserving them through persistence
  and export. Invalid vector sources are rejected before database writes;
  absent/null vector sources mean internal. **Compatibility:** this is a pinned
  unreleased Fortemi candidate contract; only full-v1 accepts 2.2.0, other
  profiles fail closed, and 1.x/2.0.0/2.1.0 behavior is retained (#3157, #3594).

### Changed

- Worker recovery scopes require trusted launcher observations or bounded
  recovery probes; worker-authored outage text alone cannot open a scope.
  One bounded ENOENT executable-binding correction consumes an existing attempt
  and preserves allowances, deadline, cancellation and policy. CLI text/JSON and
  MCP status expose sanitized
  reasons, eligibility, canary activity and bounded transition history through
  closure (#3048, #3049, #3595).
- **Behavior change:** D05 load result v2 separates conservative `reservedUsage`
  for admission/budget bounds from provider `reportedUsage` for tokens and sourced
  cost. Unknown usage stays null with a labeled known subtotal; CLI output shows
  both, and receipts retain served model and safe request ID when supplied.
  Existing v1 evidence remains verifiable and acceptable to G5 (#2682, #3582,
  #3589).
- **Behavior and upgrade note:** adopted secret-input commands require an explicit
  source without a terminal; piped input requires its stdin flag. Multiple sources
  use the shared precedence, and a selected empty/inaccessible source fails
  without fallback. Jev setup environment input now requires
  `--token-env JEV_API_KEY`; runtime credential lookup retains its existing
  contract. MCP profile login without source flags now prompts for a hidden key
  instead of delegating OAuth. Private files must be user-owned, regular,
  single-link and inaccessible to group/others; Windows file input refuses until
  ACL validation exists, with stdin/store available instead (#3079, #3597).
- U5 kernel-move probes retain all four candidate rules as always-loaded kernel
  rules: positive compliance was 0.1/0.1/0.2/0.6–0.8, below the move gates.
  Compound positive/negative probes and the ADR record ship for future
  evaluation; no candidate rule placements or reduced-kernel claims ship
  (#3292, #2944, #3602).

### Fixed

- Failed `aiwg use` deployments roll back context files using a journal of actual
  completed writes across generators, hooks, finalization and provider writers.
  **Behavior change:** files edited since the deploy wrote them are preserved
  and reported as rollback conflicts, including in structured JSON results.
  Linux uses directory-descriptor access and no-follow identity checks; other
  platforms use a checked path fallback with a documented residual race.
  A provider shim permits read-only imports when the safety layer cannot load,
  but refuses every context write in that state (#3037, #2873, #3599).
- Deploy journal identity tests hold the old inode with a hard link before
  replacement, avoiding filesystem inode-reuse flakes while retaining the
  rollback conflict assertion; the identity helper documents its remaining
  same-inode/same-bytes replacement limit (#3600).
- D05/Jev error and invalid-answer responses preserve available model, request
  ID and usage metadata. Provider-reported usage on an invalid HTTP 200 answer
  is charged instead of the full reservation; unknown usage retains its
  conservative ceiling (#2680, #3582, #3589).
- Socket post-publish audits install production dependencies with scripts
  disabled before running the evaluator, preventing the missing-`semver` crash;
  contract coverage pins dependency availability and step ordering (#3051,
  #3591).
- Socket audits wait for exact-version npm visibility of `aiwg`, `@aiwg/cli`
  and `@aiwg/cockpit` before inventory/scanning. The default wait is 45 minutes,
  configurable from 1–90; expiry records `unavailable: npm-review-pending`
  and re-dispatch guidance and remains a failing unavailable outcome. The job's
  240-minute timeout covers visibility wait, quota pacing and overhead (#3590,
  #3593).
- Knowledge Shard 2.2.0 contract schemas are registered in the repository schema
  catalog, fixing the post-merge stale-catalog failure; full-v1 corpus coverage
  runs explicitly in the shard conformance workflow (#3594, #3598).
- Rule probes accept the discovery engine's `aiwg show rule <id> --body` form.
  Cold resolution retains canonical rule IDs through staged deployment, and
  the qualified Codex runtime admits 0.163's `.sqlite-maintenance.lock` state
  file so subsequent live probes can run (#3292, #2944, #3602).
- Release comparison runs with a Codex judge or subject no longer mark pairs
  invalid because of Codex's own `tmp/arg0-linux/codex-arg0*/` helper links,
  which Codex leaves behind and reaps on a later start. The account check admits
  only those helper names at that depth when they resolve to the declared Codex
  executable, and it names the path of any other rejected symlink (#3606, #3607).

### Security

- Worker installation qualifications are signed with the existing effect-ledger
  Ed25519 key and bound to the canonical record, timestamp, project and keyring
  scope. Loading checks trusted key IDs and validity before importing an
  adapter; missing, edited, invalid or wrong-key records disable that installation.
  **Upgrade required for existing unsigned approvals:** initialize the selected
  key provider with `aiwg effect keys init` (check `effects.keyProvider`), then
  deliberately requalify with `aiwg doctor --probe-workers --qualify`. Existing
  unsigned records are never silently signed (#2959, #3596).
- Reviewed helper children receive named environment allowlists, and Codex
  profile login receives its key on stdin with bounded/redacted output. Proxy,
  CA and platform plumbing remain available; provider/deploy children that need
  provider variables retain their existing recipient contracts. The release
  comparison OpenRouter key reaches only the intended CLI environment and stays
  out of argv, retained output and reports; errors are redacted (#3079, #3597;
  #3298, #3604).
- Git package fetches (`aiwg install github:…|gitea:…`, Git marketplace
  adapters) no longer put tokens in HTTPS clone URLs, where they reached git's
  argv and child debug logs. The token reaches git through an origin-scoped
  include file in a private temporary directory, as Basic `x-access-token`
  credentials (GitHub rejects Bearer on git smart HTTP); output and errors are
  redacted, credentials embedded in URLs are refused, and SSH-agent fallback
  is unchanged. New `--token-{interactive,stdin,file,store,env}` sources take
  precedence over `GITHUB_TOKEN`/`GITEA_TOKEN` and the legacy token files.
  Windows token fetches fail closed pending ACL validation; use SSH there
  (#3079 slice 2, #3605).
- `aiwg marketplace publish --key` validates the signing PEM as a private file
  (regular, owner-only, no symlink or extra hard link) and also accepts it on
  stdin or through hidden multiline terminal entry (#3605).
- `aiwg agentcard verify` takes `--bearer-{interactive,stdin,file,store,env}`.
  **Deprecated:** the literal `--bearer <token>` still works but warns that it
  exposes the value on argv. With no source, card access stays unauthenticated
  (#3605).
- `aiwg issue import|export --live` accept `--token-*` sources ahead of the
  existing provider variables; with neither, requests stay unauthenticated as
  before. Reflected tokens are scrubbed from responses and errors (#3605).
- Still deferred to a later slice: resource bearer lookup, Jev runtime lookup,
  MCP registry literals, `cost-report` key refs, daemon/messaging, storage
  backends, UHP profiles and provider execution boundaries; see the inventory
  in `docs/cli/sensitive-values.md` (#3079).

## [2026.10.6] - 2026-10-25

### Added

- Housekeeper slice B6 (part 1, #3353): opt-in `update.install` job kind
  with a validated per-job policy (channel, patch/minor/any version policy,
  named-zone maintenance windows, `install: false` by default) and ordered
  gates — opt-in, window, version policy (never major unless explicitly
  allowed), no active AIWG work, installer preflight — recording `deferred`
  receipts on refusal and routing uncertain outcomes to
  `schedule-recovery-required` without retry. Install receipts carry
  old/new versions plus rollback guidance and surface in `aiwg housekeeper
  status`. Validated resource bounds with safe defaults (max concurrent
  jobs, queue cap with overflow receipts, timeout ceiling, child niceness,
  watch-handle cap with polling fallback), a `tools/benchmarks/housekeeper.mjs`
  script, and `docs/housekeeper-operator-guide.md`.
- Core rule class: `activation: core` rules ship a compact `<name>.core.md` body
  (at most 1024 bytes each, 6144 bytes in total) loaded by supported provider
  startup loaders in every deploy mode, ahead of kernel rules, and that budget pressure
  never demotes or spills. `anti-laziness` is the first core rule and moved to
  the always-installed `aiwg-utils` addon; `aiwg doctor` reports the core slice
  separately. The unused manifest `tiers` deploy block and the hand-condensed
  Hermes anti-laziness directive are removed, and the rule's enforcement is
  `high` everywhere (#3450).

- Memory maintenance across provider-native instructions, line memory, canonical
  context and artifact memory: read-only `aiwg memory audit`, `cost` and
  `recommend`, followed by reviewed `plan`, `apply`, read-only `verify` and
  reversible `restore`. Records separate scope, placement, lifecycle and authority;
  retain identity, lineage and tombstones; and protect pins and rare obligations.
  Recommendations expose evidence, uncertainty and retrieval impact rather than
  treating low use as permission to retire (#3278, #3279–#3285; #3544–#3556).
- Scheduled maintenance through the existing daemon: typed index verification and
  reconciliation, cache retention, update checks, timezone-aware cron with DST
  handling, durable receipts, coalesced missed runs and bounded retries. The
  optional minimal `aiwg housekeeper` profile supports daemon-free `run-once`,
  job/watch registration and explicit service installation; Linux systemd user
  units are supported, launchd is best-effort and Windows is unsupported
  (#3353 B1–B5; #3496, #3515, #3519, #3521, #3528).
- Housekeeper memory audit/recommendation jobs and digest-bound reviewed apply
  jobs. Scheduling grants no extra mutation authority; stale, interrupted, partial
  or unverifiable applies block for inspection instead of replaying (#3353 B6,
  #3557).
- Guided setup discovers projects and tools within explicit bounds, saves redacted
  versioned plans, interviews progressively, and supports review, dry-run, apply
  and resume. Optional Jev and multi-harness branches default to explicit choices;
  credentials remain references until apply, and successful actions are not
  repeated (#3449 A1–A6; #3502, #3511, #3517, #3524–#3526, #3534).
- Managed orchestration with shared admission dimensions, cumulative allowances,
  attempt accounting, durable quota cooldowns, generation fencing and proof-based
  settlement. Mission/Flow CLI and MCP dispatch share prepared worker bindings;
  trusted cross-project host authority supports fenced migration and rollback.
  This remains a pilot with a documented same-uid limitation and an isolation gate
  before general availability (#2919–#2924, #3447).
- Operator-qualified Muse direct Tier 0 dispatch through the existing installed
  adapter contract; bundled adapters remain inactive until qualification (#3181,
  #3498, #3499).
- Sourced Jev input/output pricing in the existing cost config, explicit
  `aiwg decision pricing --refresh`, offline benchmark analysis and an opt-in
  paired Jev-versus-LLM collector with checkpoints and call/spend bounds. Unknown
  costs remain unknown; ordinary `decision ask` never invokes the baseline
  (#3291, #3481, #3483, #3570).
- D05 staged load qualification harness with scoped rate/token/retained-work
  bounds, budget reservations, resource and cancellation measurements, rollback
  and exact-commit digest-bound evidence. Default execution is offline; live
  preregistration remains a draft awaiting approval (#2682, #3571).

### Changed

- Guided setup now documents interview → review → apply across the public
  provider-orchestrated installer, agent guidance, and getting-started paths
  (#3449 A6). Resume and idempotence checks cover successful, partial, and
  interrupted applies; headless parity, portable path fixtures, CLI documentation
  contracts, and a local walkthrough exercise the complete flow.

- Generated startup context is smaller (#3451). `AIWG.md` no longer `@`-imports
  `WORKSPACE.md`, and `.aiwg/aiwg.config` is a plain-path pointer (with
  `aiwg config show --project`) instead of an `@` import, so each file is reached
  through at most one `@` path. The `WORKSPACE.md` CI snapshot lists workflow
  directories with counts, and the `AIWG.md` worker health-window and supervision
  paragraphs are a one-line summary pointing to `docs/getting-started/worker-dispatch.md`.
- Regeneration no longer leaves a duplicate `# Provider workspace bootstrap`
  heading: the whole-file bootstrap wrapper and the managed block each emitted it,
  and the hook replaced only the block. The wrapper drops its copy, and existing
  duplicate headings or repeated hook blocks are repaired idempotently.

- Discovery: `aiwg show` now returns a metadata card by default, including
  governing rules, section sizes, resources and exact fetch commands. Use `--body`
  for the previous full-content output or `--section` for selected content;
  JSON and MCP follow the same contract. Cards require a content fetch before
  workflow decisions. Section headings beginning with `--` and equals-form
  section/resource arguments are accepted (#3306, #3416, #3435, #3436).
- Rules: discovery must run before recommending or declining an unchecked
  capability. Compound discovery tests pin governing-rule counts, required fetch
  commands and compiled CLI/MCP parity (#3311, #3292, #3414, #3568).
- Rule delivery uses the installed bundle set and dependency closure; rules without
  activation fall back to on-demand with a migration warning. `use all` delivers
  kernel and core rules, while Pi/OMP retain their bulk prompts. Bound-rule blocks
  use compact index pointers. Eight additional provider loaders receive core
  bodies; Grok Bot remains degraded with no core-delivery claim (#3460, #3463,
  #3471, #3473, #3457; #3487, #3490, #3512, #3513).
- Record the proposed kernel re-evaluation and its operator rejection; no rule
  files move and the proposed reduced kernel figures are not adopted (#3573,
  #3579).
- Review records optionally capture evaluator model/vendor/family, acceptance
  criteria, disagreements and re-review links. Guidance requires executable
  checks or accountable human acceptance for consequential claims: model-family
  diversity and reviewer agreement do not establish independent errors. A
  calibration procedure is supplied without claiming measured effectiveness
  (#3316, #3581).
- Provider startup regeneration projects only canonical resident entries into
  `WORKSPACE.md` as quoted data, within the existing inline budget. Memory
  apply/restore/verify report stale provider copies and the regeneration command;
  regeneration is explicit. Canonical context follows the configured artifact
  root and refuses to hide legacy local history behind an empty external store
  (#3553, #3560).
- Performance: deploy-agents and Codex helper passes run in-process when compatible;
  `AIWG_DEPLOY_SUBPROCESS=1` restores subprocess execution. One measured Codex
  deployment reduced Node processes from 160 to 1 and elapsed time from 117.6 s
  to 73.1 s under background load. Rule bindings avoid a full source index, rule
  projection runs once per provider, and no-op index builds avoid staging and
  duplicate scans (#3558, #3561, #3492, #3503, #3541, #3542).
- Every addon README labels evidence as measured, paper-reported or design intent;
  unsupported performance claims are qualified. RLM is labelled experimental,
  evaluation examples illustrative and the skill-factory evaluation document a
  plan rather than results (#3317, #3566).
- Grok Build grammar replay now uses a scrubbed authenticated 1.0.38 capture,
  covering pending/null tool statuses, usage events and terminal `end_turn`.
  This does not qualify a live 1.0.50 invocation (#2994, #3567).
- Parallelism context reports eligibility freshness, review family and local limits;
  shell-only Tier 0 guidance documents conductor check-ins and valid worker-tree
  brief/output placement (#2893, #2914, #3433, #3432, #3447).
- Export-control documentation corrects the Syria embargo table while retaining
  the EAR licensing caveat (GitHub #347, #3427).

### Fixed

- Worker resolution preserves canonical adapter registrations, ignores only
  load-time `discovery.fetchedAt` in catalog digests, and scopes qualification
  checks to considered groups. Re-resolve saved plans after upgrading. Diagnostics
  name invalid arguments, workspace mismatches, missing role effort, profile pin
  mismatches and invocation-stage recheck failures; doctor runs matching readiness
  checks (#3442, #3408, #3409, #3475, #3516; #3421, #3422, #3444, #3445,
  #3506, #3562; GitHub #363, #364).
- Worker qualification retains bounded explicit approvals per workspace and
  clarifies that approval binds the configured `accountScope` label, surviving
  native CLI account switches. Requalify when changing accounts (#3179, #3475,
  #3423, #3506).
- Worker commands preserve PATH; Codex qualification probes a model-free sandbox
  no-op under the actual allowed environment. Existing installation records need
  requalification. Tier 0 readiness is separate from the systemd launcher probe;
  guidance avoids nesting worker harnesses inside conductor sandboxes, with
  explicitly selected external sandbox execution available for Codex/Muse
  (#3474, #3466, #3518, #3497; #3477, #3520).
- Launcher resource checks receive worker/run directories and report bounded,
  sanitized refusal signals. Single-invocation health waits for stdout to drain; status
  sampling uses one monotonic clock. Deadlines before identity capture stop the
  attached transport and report the observed exit signal, retaining uncertainty
  when descendant termination cannot be proved (#3489, #3527, #3532; #3446,
  #3501, #3509, #3533, #3538, #3539; GitHub #365).
- `aiwg use` validates unknown options before writes (exit 2), accepts
  `sdlc-complete` as an alias, consolidates dry-run plans, propagates deployment
  versions and reports actual agent files. Hermes project scope is refused;
  `--no-context-files` is honored across startup writers, including Copilot
  (#3459, #3461, #3464, #3465, #3467–#3470, #3476; #3500, #3510, #3512).
- Provider preparation waits for both exit and IPC drain and never starts a new
  worker after session closure (#3488, #3491).
- Doctor distinguishes intentional kernel-only deployments from missing agents,
  counts regular native agent files rather than index entries, and reports missing
  project config with initialization guidance instead of crashing (#3462, #3465,
  #3452; #3486, #3478).
- Removal dry-runs list per-file remove/preserve decisions and reasons using the
  real ownership checks; `remove --help` documents preservation guarantees
  (#3472, #3479).
- Watch reconciliation recovers overflow, absent filenames, downtime and returning
  roots, with polling fallback and queued changes; unavailable roots never imply
  deletion. Racy same-size rewrites are detected. Index builds publish under an
  owner lock with rollback, per-index freshness targets and truthful stale status;
  release index locks reclaim only proven-dead same-host owners (#3353, #3522,
  #3484; #3519, #3521, #3523, #3493).
- Index sync warns on empty or text-poor graphs and reports quality metrics without
  changing exit status. Explicit Codex session roots add to authorized
  provider-home defaults; refresh retains the exact saved roots (#2572, #3254,
  #3425, #3424; GitHub #333).
- Release comparisons retain hard assertion regressions but use an exact sign test
  and dimension margin for judge outcomes, avoiding small-sample noise being
  labelled a regression (#3438, #3480).
- CI uses bounded native plugin shards and a dedicated forks lane for WebAssembly
  suites, preserving coverage. Mirror authentication errors fail promptly with
  redacted rotation guidance. Deterministic clock, process-drain, socket, port,
  lock and cleanup fixtures replace load-sensitive checks; doctor qualification
  fixtures reuse setup without losing public-CLI coverage (#3400, #3401, #3073,
  #3529; #3411, #3495, #3426, #3549, #3543).
- Public managed-dispatch links point to GitHub-hosted contracts so strict docsite
  links resolve (#3453).

### Security

- Update transitive body-parser to 2.4.0 for compressed-request denial of service
  GHSA-27r3-jxmh-p828, including the droid-bridge lockfile (#3577, #3580, #3051).
- Migrate AIWG schemas to native zod 4.6.7 (range `^4.6.6`) for constrained-
  collection memory exhaustion GHSA-mrhx-c7xc-m3w5. There is no zod 3 fix.
  Persisted-document parsing and all 88 advertised MCP tool contracts are
  preserved; downstream schema importers must migrate to the zod 4 API.
  Fortemi's nested zod 3.25.76 remains upstream-pending, tracked in
  the Fortemi upstream tracker (zod 4 release request filed),
  with a version-specific accepted-risk review expiring 2026-12-15 (#3577, #3051).
- MCP shared writers now refuse malformed, unreadable or wrongly shaped
  registries instead of overwriting them. Provider writes, profile exports and
  cleanup use checked atomic destinations, reject symlink escapes and create
  private outputs/backups. Credential-bearing standalone registry updates tighten
  existing files to 0600 with a warning; newly created private parents are 0700.
  Codex permits a symlinked user root but refuses symlinked directories below it;
  malformed existing TOML is refused (#3565, #3572, #3574).
- Worker version probes retry ETXTBSY within the existing timeout while binaries
  are being updated, preserving the error if the bound expires (#3575).
- Socket release auditing is a working gate: 500-component batches, quota pacing,
  live alert-shape validation and exclusion of unpublished workspace packages.
  First-party capability reviews never cover third-party code; third-party
  capability reviews bind artifact hashes and require re-review on version/hash
  changes. Empty advisory identifiers are treated as absent, not malformed CVEs.
  The reviewed release-state audit reported zero blocking and zero unavailable
  components (#3051, #3564, #3576, #3578).
- Executor re-registration requires its current bearer token; token comparisons
  are constant-time and token stores/cache files private. Legacy executors must
  supply `AIWG_EXECUTOR_TOKEN` once to establish the restart cache. Host-bound
  identities authenticate only through live or protected host records (#3439,
  #2923, #3482, #3447).
- Systemd worker launches fail closed when their native sandbox cannot start.
  Policy-selected `native-sandbox` mode is opt-in, Codex-only and records the
  absence of cgroup memory/kill isolation; doctor/status warn for every selecting
  group. Unverified/external renderers and unsupported MCP launches are refused
  (GitHub #366, #367; #3448, #3494).
- Resolve CodeQL findings in comment sanitization, shell-free config editor
  execution and cockpit origin enforcement; patch Vite/Vitest and VS Code's
  markdown-it lockfiles. The Tauri/Wry glib 0.18 dependency remains upstream-bound
  (#3418, #3413; #3420, #3417, #3434).

### Removed

- Remove the unused manifest `tiers` deploy block and redundant Hermes
  anti-laziness directive in favor of core-rule projection (#3450, #3458).
- Remove the inert `use --dev` flag from guidance; source installs are detected
  automatically (#3469, #3500).

## [2026.10.5] - 2026-10-21

### Added

- `aiwg sessions import-discovered --carry-forward <old-catalog>` rebuilds a
  session catalog from current sources plus the history kept in the previous
  catalog. Old rows are opened read-only and re-imported through the current
  redaction policy, with per-provider carry-forward counts in the receipt (#3403).
- `--index-workers` and `AIWG_INDEX_WORKERS` set the index preparation pool size;
  `0` prepares serially (#3405).

### Fixed

- Session discovery now uses the providers configured in `.aiwg/aiwg.config`.
  Refresh keeps previously granted roots and warns when configured and recorded
  scope differ, so a narrow manifest no longer drops whole providers on rebuild.
  A legacy manifest without root grants needs one explicit `aiwg sessions discover`
  (#3402).
- Session import redaction now catches credential values on the line after the
  separator (`password:` then the value, `TOKEN=` then the value), including
  indented and backtick forms, across credential, environment, bearer,
  authorization, cookie and credential-URL patterns (#3404).
- `aiwg index refresh` no longer aborts on a heap-exhausted preparation worker.
  Preparation runs in child processes, files over 1 MiB are prepared serially, and
  a failed pool is reaped and its unfinished work retried serially (#3405).
- Claude session discovery reaches workspace subfolders and worktrees (#3403).

## [2026.10.4] - 2026-10-21

### Added

- Scoped rule inventory and complete body export for workspace, user, installation,
  and catalog views, with capability, activation, tier, and provider filters (#3382).
- Governing rules and required fetch checks in capability discovery, with explicit
  activation metadata and operator pins across provider context delivery (#3292).
- Optional release qualification and provider-specific comparison adapters
  (#3201, #3298), alongside direct signed-tag stable publication.

- Add offline decision-offload readiness and adoption reports to status, doctor
  and steward, with correlated checkpoint records and generated startup/compact
  instructions for explicitly enabled installations (#2948).

- Opt-in decision ask agreement acceptance (`min_agreement`, confidence floor
  default 0.55), answer-rule telemetry, early stopping when neither rule can
  succeed, accurate escalation reporting, and tokens per answered decision in
  stats grouped by pass policy (#3297).
- Add configurable multi-pass Jev decision validation with escalation, bounded
  concurrency and a shared timeout; CLI/MCP sampling overrides, aggregate JSON,
  ledger agreement telemetry and hit rates grouped by pass policy/escalation.
  Defaults to 5 passes, escalating to twice the pass count (10) (#3274).
- `decision.enabled` in project or user config enables the decision runtime
  persistently; `AIWG_DECISION_ENABLED` still overrides, and status reports
  `enabledSource` (#3275).
- Operator rule pins: project/user selectors, reusable capability groups, `aiwg rules` commands, six-provider always-loaded projection, budget previews, and local pin visibility (#3295).

- Session import size limits are configurable: `sessions.import.max_record_bytes`
  (default 64 MiB) and `sessions.import.max_source_bytes` (default 1 GiB, `0` means
  unlimited), via config, `AIWG_SESSIONS_IMPORT_MAX_RECORD_BYTES` /
  `AIWG_SESSIONS_IMPORT_MAX_SOURCE_BYTES`, or `--max-record-bytes` / `--max-source-bytes`
  (flag > env > config > default). JSONL sources are streamed with bounded memory,
  and limit diagnostics name the setting that was hit (#340, Gitea #3264).
- Add `sessions.import.exclude` (session IDs or absolute/`~` path globs, also
  `AIWG_SESSIONS_IMPORT_EXCLUDE` and repeatable `--exclude`). Matching sources are
  skipped before they are read and reported as `excluded`, not rejected (#340, Gitea #3264).

- `aiwg index refresh` also refreshes the runtime (toolsmith), models and local issues
  indexes, selectable with `--only runtime|models|issues` (#330, Gitea #3251).
- Add design documents for account-scoped Grok Bot sessions (#316, Gitea #3232),
  live session tail and attach (#311, Gitea #3228), and native Grok Build and Hermes
  session discovery (#312, Gitea #3229). Documentation only.
- Add `aiwg sessions reindex --all-workspaces` to rebuild search and analytics
  indexes for every workspace in the selected catalog; `index refresh --full` now
  reindexes every scope in each selected catalog (#318, Gitea #3234).
- Add `aiwg index refresh` for incremental graph, existing Fortemi cache, and
  authorized session catalog maintenance, with host locking, resumable checkpoints,
  resource deferral, dry-run planning, and a versioned JSON report (#310, Gitea #3227).

### Fixed

- Provider deployment preparation keeps worker IPC alive until asynchronous preparation returns its result.

- Stable releases publish smoke-tested packages directly from a signed stable tag;
  quarterly cross-provider harness qualification is optional and does not gate publication.

- Keep offline decision-offload reports and rule inventories read-only when
  invoked through the public CLI, including installation and index cache state
  (#2948).

- Avoid costly email-pattern scans on large session records without an at-sign,
  preserving redaction behavior and existing performance bounds (#3273).
- Preserve compact decision-offload activation during context regeneration and
  compaction, and clarify bounded worker-routing decisions (#2948).
- Avoid redundant Pi addon deployment processes while preserving deployed files.
- Ship the decision-offload reporting helper in the lightweight CLI package.
- Partition default and package lifecycle tests into required native shards while
  preserving coverage, process cleanup checks, and existing time limits.
- Bound worker cleanup, preserve failure causes, and improve session import memory
  use and framework-index reuse.

- Key framework indexes, Fortemi caches, fingerprint receipts and graph sidecars by the canonical AIWG package root, so switching installations cannot overwrite another root's capability index; legacy installs rebuild once into their root's directory (#3308).
- Behavior directive collisions now honor numeric `priority` (default `0`), with later attachment breaking ties; warnings identify the winning and losing behaviors and priorities (#3312).
- Grounding claim verification now requires literal content support, rejects direct negation with a correction, and returns evidence locators instead of verifying on retrieval relevance alone (#3313).
- MissionConductor reports execution mode and scorer identity, leaves plan-only cycles pending, and requires an explicit outcome scorer for best-output selection instead of ranking by output length (#3314).
- `aiwg show` and `aiwg discover` reconcile the shared framework index with the runtime's sources when a cheap fingerprint (runtime version, Git HEAD, bundle manifests) changes, so skills such as research-complete `induct-research` are found after a runtime update; only one process rebuilds at a time. Installed frameworks are no longer labelled corpus-only, and `induct-research` gains natural-language triggers (#3304).
- The by-grade index view, stale-queue grade column and corpus snapshot fall back to a reference's frontmatter `grade` when it has no radar sidecar, instead of listing graded papers as Ungraded (#2571).
- Codex MCP profile launches and logins keep the operator's AIWG configuration directory (`AIWG_CONFIG`) when they switch `HOME` to the profile runtime home, so development installs and channels stay visible inside the profile (#3289).
- Decision graph runs that fail admission or settlement before a Flow observation (for example after a wall-clock deadline) now report that node failure instead of `missing Flow graph observation`; DAG-033/DAG-034 fixtures use fixed clocks so they no longer fail under CPU contention (#3293).
- Ralph external launcher no longer reports `timedOut: true` on a cancelled run whose deadline passes during asynchronous cleanup; the winning stop cause is snapshotted before cleanup in both capture paths.
- Credentials are redacted on import before anything is stored or indexed, across
  every catalog sink (events, sessions, sources, extensions, FTS, analytics, receipts,
  checkpoints, diagnostics, candidates, audit and export plans). Detection now also
  covers JWTs, Google, Slack webhook, Stripe, GitLab, xAI, npm, Hugging Face,
  Anthropic and AWS secrets, extra private-key formats and netrc entries (#340, Gitea #3264).
- Codex child and forked rollouts keep their own session ID instead of taking the
  ID of the parent `session_meta` they replay. Lineage and inherited-record markers
  are recorded. Existing catalogs need a fresh import to drop duplicates that are
  already stored (#339, Gitea #3263).
- `aiwg index refresh` runs the host-scoped models job once per refresh and probes
  the runtime once, publishing each workspace's runtime catalog from that result
  instead of re-running both for every workspace (#338, Gitea #3261).
- Sessions whose recorded worktree or subfolder has since been deleted are attributed
  to the workspace that enclosed them instead of landing in no catalog (#335, Gitea #3258).
- Session JSONL readers split records on LF only, so valid records containing raw
  U+2028/U+2029 are no longer rejected as malformed or truncated (#336, Gitea #3259).
- Pi session import resumes from its stored checkpoint instead of rejecting unchanged
  sources as truncated; Pi now records byte cursors (#337, Gitea #3260).
- `aiwg index refresh` treats per-source session rejections as a partial import
  rather than a job error, and clears its checkpoint after every finished run so
  later runs no longer skip completed jobs (#328, Gitea #3249).
- `aiwg index refresh` accepts repeatable `--root`, follows symlinked workspace
  directories with cycle protection, and matches sessions recorded under the logical
  (symlinked) workspace path (#329, Gitea #3250).
- Session refresh uses every authorized discovery manifest recorded for a workspace
  and reports workspaces without one (`noManifest`) instead of skipping them
  silently (#331, Gitea #3252).
- `aiwg sessions discover --json` drains stdout before exiting, so piped output is
  complete (#332, Gitea #3253).
- Install-identity diagnostics name the running and registered installs and give
  adoption or removal guidance; `doctor` detects shadowing copies on PATH and in other
  nvm Node versions (#334, Gitea #3255).
- Evaluate inferred session lifecycle against the current time on catalog reads, so
  provisional `active` sessions age out after the inactivity threshold without
  re-import (#308, Gitea #3225).
- Reclaim the import lease immediately from a dead same-host owner, mark orphaned
  `running` batch imports `interrupted` after SIGKILL, and report recovered runs
  (#309, Gitea #3226).
- Report a batch import `complete` when every in-scope source is accounted for, and
  list providers outside that scope under `coverage.unresolvedProviders`; batch and
  coverage contracts move to 2.0.0 with legacy runs still readable (#313, Gitea #3230).
- Skip dependency reconstruction and output rewrites on no-op incremental index
  builds (#314, Gitea #3231).
- Classify read-only or permission-denied filesystem failures during model discovery
  as `environment`, and strip terminal escapes from diagnostics (#320, Gitea #3236).
- Find runtime tools in common user bin directories when PATH is narrower, report
  added and removed tools, and skip unchanged toolsmith refreshes (#321, Gitea #3237).
- Report launcher and runtime versions separately and warn in `doctor` when they
  differ (#322, Gitea #3238).
- Attribute oversized Muse sessions using a bounded tail fallback instead of leaving
  them inconclusive (#326, Gitea #3242).
- Match Claude Code project-folder encoding for workspace paths containing dots,
  spaces or underscores, using the transcript `cwd` to resolve collisions
  (#327, Gitea #3243).
- Record which limit (configured and observed) or which schema path and validator
  code caused a source rejection in batch receipts and diagnostics, without
  transcript content (#317, Gitea #3233).
- List sessions newest first by `updatedAt`, with session IDs descending to break
  ties and undated sessions last; cursors continue to older sessions (#319, Gitea #3235).
- Make the storage-containment missing-root trust test independent of filesystem
  inode reuse (#323, Gitea #3239).
- Attribute Codex, Muse and OMP sessions started in a workspace subfolder or a
  linked git worktree to the nearest enclosing workspace, without sibling-prefix
  matches; discovery reports subfolder and worktree match counts (#324, Gitea #3240).
- Discover Codex sessions across the default root, `CODEX_HOME`, role-profile homes
  under `~/.codex/roles-runtime/*` and configured `sessions.codex_roots`, deduplicating
  rollouts by session id and reporting per-root counts (#325, Gitea #3241).
- Rebuild session analytics only for sessions affected by committed incremental
  imports, index source/batch totals and aggregate them in one query, and skip
  verified analytics scans and use covering indexes for FTS checks on open,
  while repairing desynchronized analytics and FTS tables (#306).
- Accept null Grok Bot replica hints and skip unknown send-message types while
  retaining validation for known types; include field paths and codes in malformed
  source diagnostics without exposing transcript values (#307, Gitea #3224).
- Extract citation-sidecar graph edges from the resolution column of registered
  bibliographic and relationship tables in Incoming/Outgoing sections. Skip explicitly
  topical/thematic, related, conditional, or non-citation declarations and ambiguous
  rows; preserve verified citations in mixed tables (#3186).

## [2026.10.3] - 2026-10-14

> 2026.10.2 was tagged (`v2026.10.2`) but never published: its npm publish jobs failed
> runner-specific tests. Its changes ship in 2026.10.3 together with the publish-job fixes below.

### Fixed

- Make publish-job tests independent of the runner: worker-installation and model-invocation fixtures copy Node to a private single-link executable instead of reusing the runner's (often user-writable) binary, and clock-, deadline-, HOME- and network-sensitive tests are deterministic on GitHub's toolcache Node 24 and the Node 20 publish container.
- Drain captured script output to prevent pipe-buffer deadlocks during compound-memory previews; retain at most 1 MiB of stderr for failure diagnostics.
- Retry GitHub tag polling only for HTTP 404 / Not Found responses; fail immediately on authentication and other `gh api` errors with token-redacted diagnostics.
- Wait for the MCP overflow error event with stream-driven FIFO reads in worker
  termination tests, preventing false failures under CI CPU contention (#3131).
- Remaining CodeQL findings after the security sweep (#3093–#3097, #3099 follow-up): use argv for synchronous command callers, guard every nested configuration key, anchor and escape test hostname patterns, and replace generated runtime test code with static fixtures. Review follow-up (#3116) preserves Windows npm shim execution and symlinked script entry points, escapes tmux separators, retains Windows eval script quoting, rejects Git push option operands, and passes ClawHub queries, editor file paths, npm package names, and Git revision ranges safely. Windows command resolution honors explicit relative paths against the invocation directory and applies PATHEXT to dotted names with unrecognized extensions while preserving PATH directory precedence. `sync-upstream` prefers native editors and launches `.cmd`/`.bat` editors through ComSpec with separately quoted arguments and delayed expansion disabled.

- Parse skill platform frontmatter with YAML to preserve comments and scalar restrictions,
  fail closed on malformed restrictions, and quote YAML 1.1 boolean words in injected
  metadata (#3109).

- Correct JavaScript test-name and OpenClaw handler-comment escaping, TOML hook/MCP
  encoding, and YAML hook/metadata keys and nested values; preserve noncanonical
  numeric test examples and reject invalid generator string inputs; warn explicitly
  when Vault provisioning opts out of TLS verification (#3096).

### Added

- `address-issues`, `aiwg-mission`, and `subagent-scoping` Rule 9 (Tier 0 direct handoff) now pass a
  `--caller <skill-or-rule>:<checkpoint>` tag at each Jev-first bounded-decision checkpoint (worker/model/effort
  pick, environmental-vs-real failure triage, and — in `address-issues` — review-verdict follow-up and
  reviewer-minor fix-now-vs-defer), so `aiwg decision stats --group-by caller` reports adoption per
  checkpoint. Every checkpoint still degrades to the prior LLM-decides-it-yourself behavior on `fallback`
  or when the decision engine isn't configured — the `--caller` tag is additive, never a hard dependency.
  The full caller-tag table is documented in the `decision-offload` skill.
- `src/process/bounded-child-process.mjs` (#3062) provides `boundedExecSync`/`boundedExecFileSync`/
  `boundedSpawnSync` wrappers over Node's synchronous child-process APIs, each taking a required
  `tier` (`quick` 30s / `network` 2m / `long` 10m, the `long` bound overridable via
  `AIWG_SYNC_LONG_TIMEOUT_MS`, `0` disables it) right before the normal options argument. A bounded
  call never inherits stdin, kills with SIGKILL at the bound (Node's own `timeout`+`killSignal` sends
  one signal and then keeps blocking forever if the child ignores it — confirmed with a real
  SIGTERM-ignoring child), and enriches the resulting `ETIMEDOUT` error/result with the command, tier
  and bound while leaving `code`/`signal`/`status` exactly as Node set them. `tools/testing/
  check-sync-child-process-timeouts.mjs` now scans `src/`, `tools/` and `bin/` in addition to the
  pre-existing `test/` scan and fails on any unbounded call there (`npm run
  lint:test-process-timeouts`; `npm run lint:test-process-timeouts:report` prints counts by directory
  without failing).
  Interactive-by-design calls (an editor, a login flow, handing the terminal to a harness binary) are
  exempted via a `// sync-spawn: interactive <anchor>` comment at the call site paired with an entry
  in `tools/testing/sync-spawn-allowlist.json`; the gate fails (even in report mode) on a stale
  allow-list entry or one with an unsupported `kind`.
- Every non-interactive synchronous child-process call under `src/` now goes through the bounded
  helper above, each with a tier chosen by what the command does (local query, network call, or
  install/clone/build-shaped work) rather than where the call site lives (#3062). The remaining
  interactive sites (an editor, codex exec/login, the configured provider binary, and arbitrary
  manifest-defined shell commands/scripts) are unchanged and documented in the allow-list.
- Every remaining interactive call site is now headless-safe (#3062): any input a person would
  supply interactively has a command-line argument, and without a terminal attached a missing
  argument refuses immediately (naming it) instead of spawning anything.
  - `aiwg config edit --print-path` prints the resolved config file path and exits — the headless
    equivalent of opening `$EDITOR`/`$VISUAL`. Without a terminal and without `--print-path`,
    `aiwg config edit` now refuses, naming it and `aiwg config set <key> <value>`.
  - `aiwg session --prompt <text>` / `--prompt-file <path>` runs a provider headless, bounded
    (`long` tier), with the prompt delivered off argv wherever the provider documents a transport
    for it (never on argv, never a shell string): `claude --print --input-format text` (stdin),
    `codex exec -` (stdin), `dsh --profile headless -` (stdin), or `opencode run --format json -f
    <temp-file>` (private temp file — binary disassembly found no stdin support in `opencode run`
    at all). Without a terminal and without a prompt, a spawnable provider now refuses instead of
    hanging waiting for one; a provider with no evidenced non-interactive form refuses
    `--prompt`/`--prompt-file` rather than guessing an invocation; a provider with no spawnable
    binary at all (IDE-integrated, e.g. Factory) refuses outright instead of silently discarding
    the prompt and printing IDE guidance at exit 0 — checked before any pre-flight step runs.
    `--non-interactive` forces the non-interactive decision even with a terminal attached.
    `aiwg session --provider codex --profile <p> --prompt <text>` maps to `codex exec -` (prompt on
    stdin) inside that profile's runtime home, likewise bounded.
  - `aiwg mcp profile login <name> [--api-key-env <ENV_VAR_NAME>]` (#3069) wires
    `loginInProfile()` (`src/mcp/adapters/codex-runtime.ts`) to the CLI: interactive OAuth with a
    terminal, or headless via `--api-key-env`, which reads the key from that environment variable
    over stdin (never argv, never in logs or error messages) and runs `codex login
    --with-api-key`. Without a terminal and without `--api-key-env`, refuses naming the argument;
    an unset named variable errors naming the variable (never a value).
  - Every helper call whose exit code was derived from `result.status ?? 0` now treats a `null`/
    killed/signaled/failed-to-spawn result as a failure, never success, and surfaces the bounded
    helper's `error`/`signal` diagnostic (e.g. the enriched timeout message naming the bound and
    override variable) instead of dropping it — `aiwg session`'s headless and interactive launch
    paths, doctor/sync/mcp-inject self-invocations, `codex login`, `aiwg config gitignore`,
    `aiwg diagnose`'s `tar` step, and `aiwg setup-run`'s script/shell-command steps.
  - `aiwg init` gains arguments for its three remaining wizard inputs: `--providers <list>`
    (provider selection), `--default-scripts true|false`, and repeatable `--script
    <name>=<command>` (custom scripts) — each skips its interactive question when supplied, with
    or without a terminal. `aiwg setup project` now does the same for every one of its existing
    flags (previously they only changed the *default* a still-asked question used): a value
    already supplied by flag is never re-asked, only genuinely missing ones prompt. Every
    value-taking flag across `init`/`setup project`/`setup-run`/`mcp profile login` is parsed
    strictly — present with no value, or immediately followed by another flag, is now a usage
    error (exit 2) naming the flag, raised before any preflight, spawn, or write, instead of being
    silently treated as "not given". The shared interactive decision
    (`isInteractive(explicitNonInteractive)`, `src/cli/env.ts`) now takes the command's own
    explicit non-interactive flag as input everywhere it's used (`init`, `session`
    `--non-interactive`, `setup project`, `tools/contrib/sync-upstream.mjs`'s duplicated
    equivalent) instead of each site re-deriving a narrower TTY-only or `CI==='true'`-only check.
  - `aiwg setup-run` steps are now preflighted recursively (including nested `platform-route`
    steps) *before* any step executes, rather than refusing mid-sequence inside the per-step loop —
    an earlier normal step can no longer run ahead of a later step's refusal. A `type: ask` step
    with every param it declares (via the same `params` field a `script` step already uses for env
    vars) already resolved via `--param`/`--params-file`/env/default now runs headless instead of
    always refusing; one with a param still missing, or declaring none at all, is refused up front
    naming the missing names — there is no interactive-capture mechanism for `ask` steps in this
    CLI, with or without a terminal.
  - `tools/contrib/sync-upstream.mjs`'s conflict-resolution prompt ("Choice [1-4]") gains
    `--on-conflict <1-4>`, answering it headlessly (choice `1`, opening `$EDITOR`, still refuses
    without a terminal even when given, since it is interactive by nature); its interactive
    detection now matches the shared `isInteractive()` semantics (TTY + TERM + CI vars) instead of
    checking `stdin.isTTY` alone; and its `git fetch upstream`/`git push` calls now use the
    `network` tier instead of the default `quick` tier.
  - The UAT hang guard (`test/uat/sync-headless-interactive.uat.ts`) now supervises each spawned
    CLI process asynchronously with an independent hard deadline that sends `SIGKILL` to the whole
    process group, instead of a synchronous `spawnSync` with Node's native `timeout` — which sends
    `SIGTERM` once and then blocks the *calling* thread until the child exits, so a CLI that traps
    SIGTERM (or has a descendant still blocked in its own synchronous child call) could hang the
    test process too, past even Vitest's own per-test timeout. A dedicated fixture
    (`test/uat/fixtures/blocking-descendant.mjs`) that ignores SIGTERM and blocks on a
    SIGTERM-ignoring grandchild proves the new guard still reaches it.
  - `aiwg setup-run` manifest steps (`script`/`verify`/`detect`/`os-config`) run bounded with
    stdin ignored whenever no terminal is attached, instead of inheriting stdio and potentially
    hanging on a command that tries to prompt; with a terminal, unchanged. A step may now declare
    `interactive: true` in its manifest to be refused up front (naming the step) instead of run at
    all when no terminal is attached.
  - `tools/contrib/sync-upstream.mjs`'s conflict-resolution editor launch is marked on the
    sync-spawn allow-list; it already refuses to reach the editor without a terminal (prints the
    file to edit instead), unchanged by this work.
- `aiwg init` and `aiwg setup project` accept `--worker-dispatch enable|decline` (#3062), answering
  the direct-worker-dispatch opt-in question directly instead of leaving it unanswerable headless:
  `enable` writes `parallelism.worker_dispatch: true` and nothing else; `decline` writes
  `setup.worker_dispatch_offer: "declined"` and nothing else. Honored with or without a terminal
  (suppressing the interactive question either way) and even when fewer than two worker CLIs are
  detected — an explicit choice overrides the presence-only detection gate. `--dry-run` never
  writes it; `aiwg setup project --json` reports the would-be choice under
  `worker_dispatch_offer.applied_choice`. An unrecognized value exits non-zero naming
  `enable`/`decline`. The one-line hint shown without a terminal and without the argument now also
  names `--worker-dispatch`.
- A second #3062 review round fixed a real credential-exposure bug and several remaining gaps in
  the work above:
  - **Security fix:** `loginInProfile()`'s `--api-key-env` path (`src/mcp/adapters/codex-runtime.ts`)
    placed the API key in `boundedSpawnSync`'s `input` option, which sits inside the options object
    `child_process` hands to its native binding — printed verbatim by `NODE_DEBUG=child_process` (and
    any other dump of those options), and the named variable was also still present in the child's
    inherited environment. It now launches `codex login --with-api-key` with an async `spawn()`
    (never a sync call with `input` at all) and writes the key directly to the already-created
    child's own `stdin` stream after spawning; the child's environment excludes the named variable
    and any other variable holding the identical value. A dedicated end-to-end test
    (`test/unit/mcp/codex-login-credential-safety.test.ts`) runs this under
    `NODE_DEBUG=child_process` against a stub `codex` and asserts the fake key appears nowhere in
    the parent's own stdout/stderr, and that the stub receives it only on stdin, never in its own
    argv or environment.
  - `aiwg mcp profile login` resolved its TypeScript-authored adapter through a src/dist-aware
    resolver that falls back to loading TypeScript *source* when no build exists — but that
    source module's own internal imports have no compiled sibling under `src/` either, so the
    fallback failed deep inside the adapter with an unrelated `ERR_MODULE_NOT_FOUND`, on every Node
    version. It now loads the compiled module directly and, when it is missing, reports one
    actionable line (run `npm run build:cli`, or use an installed `aiwg`) instead of attempting a
    source fallback at all.
  - The shared strict flag parser (`src/cli/flag-parsing.ts`) tokenizes once per call, stops
    recognizing flags at a bare `--` terminator, accepts both `--flag value` and `--flag=value`,
    and validates **every** occurrence of a repeated flag — a previously-valid first occurrence no
    longer hides a malformed later one. A value starting with a single `-` is accepted; a
    space-separated value starting with `--` is still treated as missing (use `--flag=--literal`
    when a value must start with `--`). An empty-string value is now rejected for
    `--prompt`/`--prompt-file`/`--api-key-env`/`--worker-dispatch` specifically. Repeated-flag
    precedence is configurable per call and now matches each command's own pre-#3062 behavior:
    `aiwg session`'s flags are last-occurrence-wins (restoring a real regression the first round
    introduced by always resolving to the first occurrence); every other touched command remains
    first-occurrence-wins, unchanged. `tools/contrib/sync-upstream.mjs`'s `--on-conflict` and
    `src/mcp/cli.mjs`'s `--api-key-env` (both plain-JS duplicates of the shared parser, for the same
    source/dist reasons documented at each site) gained the same validation.
  - `aiwg init` gains `--custom-scripts true|false`, answering "add a custom script?" directly
    (`false` declines outright) when `--script` itself was not given — closing the one remaining
    selective-prompting gap (`aiwg init` with providers/default-scripts/worker-dispatch all supplied
    still asked this one question).
  - `aiwg setup-run` steps marked `interactive: true` now run headless when every name in their own
    `params` field is resolved, instead of always being refused without a terminal — this field was
    already optional and already used by `type: ask` steps; the bug was that `interactive: true`
    steps never got the same treatment. Declared `ask`-step inputs still missing **at a terminal**
    are now prompted for (the answer threads into every later step's env, same as a
    `--param`-supplied one); an `ask` step declaring no params at all remains always refused, with
    or without a terminal — one of exactly two permanent exceptions (the other: the contributor
    sync-upstream strategy choice stays unargumented). The manifest step preflight (which runs
    before any selected step executes) now also rejects a selected `agentic`/`chain` step up front —
    both are refused unconditionally once reached — and recurses into the entire recovery sequence
    any selected step's `on_fail` names, so a blocked recovery step can no longer let an earlier,
    unrelated step run first.
  - `aiwg setup project` now checks whether an unattended write can ever be confirmed
    (`--yes`/terminal/`--dry-run`) *before* building the project plan, which makes four `git` calls
    on its own — the refusal used to happen only after those calls (and the full plan print)
    already ran. `aiwg session --prompt` for a provider that is spawnable but has no evidenced
    headless transport (e.g. `antigravity`) is now checked in the same early spot as the
    non-spawnable case, before the version-check/doctor/deployment/mcp-inject pre-flight runs.
  - OpenCode's headless prompt temp file (`src/cli/handlers/session.ts`) now gets an explicit
    `0600` mode via an exclusive create (`flag: 'wx'`), and cleanup ownership for its private
    `mkdtemp()` directory starts immediately after that directory is created — before the write —
    so a failed write cannot leave the directory behind any more than a failed launch would. The
    directory itself stays under the system temp directory (never a custom location).
  - The UAT hang guard (`test/uat/sync-headless-interactive.uat.ts`) now kills the whole process
    group on the child's *ordinary* exit too, not only on the hang-guard timeout, and waits for
    `'close'` (stdio fully drained) rather than `'exit'` before settling — the first round's version
    settled on `exit` and never cleaned the remaining group at all, so a surviving descendant could
    leak even when the direct child exited cleanly and quickly. Settles independently via a short
    grace timer if a group kill ever fails for a reason other than "already gone". A new fixture
    (`test/uat/fixtures/parent-exits-first.mjs`) proves a surviving grandchild is reaped even when
    its parent's own exit is fast and ordinary. Every stub executable placed on `PATH` now gets an
    absolute `#!<process.execPath>` shebang instead of `#!/usr/bin/env node`, so resolving it never
    depends on `env` or on `PATH` containing a `node` at all.
- A go/no-go review of #3062 found four blockers, all fixed in a third round:
  - **Startup order (security):** `bin/aiwg.mjs` used to run a background update-notifier bootstrap
    before it knew which command was running at all — and that bootstrap child copied the whole
    parent environment. Under `NODE_DEBUG=child_process`, a credential-bearing variable the *command
    itself* was about to read (`--api-key-env` for `aiwg mcp profile login`, or `JEV_API_KEY`/
    `AIWG_DECISION_JEV_API_KEY` for `aiwg decision setup jev`) printed in the bootstrap's own spawn
    diagnostics before the command's own (already-careful) handling ever ran. Fixed two ways,
    composing for defense in depth: `bin/aiwg.mjs` now resolves whether the invocation is one of
    these two credential-handling commands from argv alone, before starting the notifier bootstrap
    (or any other bootstrap subprocess) at all for either one; and the notifier's own background
    child (`src/update/notifier.mjs`) now gets an explicit environment allow-list
    (`PATH`/`HOME`/`USERPROFILE`/`HOMEDRIVE`/`HOMEPATH`/`AIWG_CONFIG`/`NODE_EXTRA_CA_CERTS`) instead
    of a full copy of the parent's, so a secret this CLI does not yet know to name is still never
    copied into it, for *any* command. A second, independently-discovered instance of the same
    full-environment-copy pattern — installation-identity creation's own `which`/`where.exe` lookup
    for `git` (`src/installation/manager.mjs`), which runs before dispatch on every first invocation
    — is now also PATH-only (plus `PATHEXT`/`SystemRoot` on Windows).
  - **More secure ways to supply a credential:** `aiwg mcp profile login` gains `--api-key-stdin`
    (piped from a secret manager, never touching an environment variable or argv) and
    `--api-key-file <path>` (refused unless the file is a regular file, not a symlink, with exactly
    one hard link, owned by the current user, and not readable/writable by group or other) alongside
    the existing (now least-preferred) `--api-key-env`. Exactly one of the three may be given; more
    than one is a usage error naming the flags given; none at all without a terminal errors naming
    all three. In every case the key reaches `codex` over stdin only. See "Supplying Credentials
    Safely" in `docs/mcp/codex-profiles.md`.
  - **Unhandled EPIPE:** `loginInProfile()`'s async `--with-api-key` launch
    (`src/mcp/adapters/codex-runtime.ts`) wrote to the child's stdin with no error listener and no
    completion callback — a `codex` that exited (or closed stdin) before reading raised an unhandled
    `EPIPE`/`ECONNRESET`, an uncaught exception rather than a normal failure result. Stdin error,
    write completion, child `error`, child `exit`, and the deadline timer now all funnel through one
    settle function that runs exactly once, always clears the timer and removes its own listeners,
    and kills the child if it is still running when settling on a failure.
  - **Setup-run recovery preflight was too eager:** `aiwg setup-run`'s preflight used to recurse into
    every selected step's `on_fail` recovery procedure up front, before the main sequence even ran —
    refusing a manifest whose main sequence would succeed outright, solely because its *unused*
    recovery contained something unsupported, and (with no cycle protection) recursing without bound
    on a recovery procedure that referenced itself (`RangeError: Maximum call stack size exceeded`).
    The main sequence's own preflight no longer looks at `on_fail` at all; a recovery procedure is now
    preflighted completely, but only at the moment a failure actually selects it, before any of its
    steps run. A manifest-validation-time graph check (`detectRecoveryReferenceCycles`, independent of
    the step preflight) catches a cycle among recovery procedures themselves as a clean validation
    error instead of a stack overflow.
  - **`aiwg session`'s `mcp` detection:** `args.includes('mcp')` (and the equivalent hand-rolled loop
    this replaced, which already shipped on `main`) matched the literal word `mcp` anywhere in argv —
    including inside a free-text `--prompt`/`--prompt-file` value (`aiwg session --prompt mcp` set
    `mcp: true` and reached MCP config injection) or after a bare `--` terminator (`--persist` there
    was still honored). `--no-repair`/`--persist`/`--non-interactive` had the same gap. The shared
    flag parser (`src/cli/flag-parsing.ts`) gained `hasPositionalOrSwitch()`: a positional word or
    boolean switch now excludes anything consumed as a value-taking flag's own value, and stops
    recognizing anything at or after `--`, same as the value-flag parser already did.
- `aiwg decision ask` (CLI and MCP) now appends exactly one record per **completed** call —
  including `fallback` and `not-configured` outcomes, never a usage error — to a decision ledger
  (`.aiwg/decision/ledger.jsonl`, resolved like `aiwg artifacts path`). The ledger's trust boundary is
  the local filesystem under the project artifact root, owned by the same user running `aiwg` — not a
  defense against a hostile process already running as that user. The writer uses only portable Node
  primitives (`mkdir`/`lstat` for the directory, `open`+`fstat` for the file, `O_NOFOLLOW` where the
  platform defines it): a symlinked directory or file, or a file with more than one hard link, is
  skipped with one warning and never modified (no chmod, no truncation — an existing file/directory
  that fails a safety check is left exactly as it was). Records carry provider, session id, decision
  kind, choice ids (at most 10; `choiceCount`/`choiceIdsTruncated` report how many there really were),
  `answerIndex` (the selected option's position, surviving redaction), question/context SHA-256
  digests, outcome, model, Jev usage, latency, and an estimated-LLM-tokens-avoided figure with its
  method. Every persisted field — including `model` — is redacted; `--record-text` additionally stores
  redacted, length-capped question/context text. `--session`/`--caller` must match
  `^[A-Za-z0-9_.:/@-]{1,96}$` (CLI: exit 2; MCP: dropped), covering documented forms like
  `address-issues:worker-pick`. Recording — including attribution/provider resolution — is bounded by
  a 250ms deadline and warns at most once; on timeout the warning says "completion unknown" (the
  in-flight attempt cannot be cancelled, but no later stage of it starts), and it never changes the
  `ask` result or exit code. `aiwg decision history` and `aiwg decision stats` read the ledger offline,
  strictly validating each record (calendar timestamps, confidence/threshold ranges, non-negative token
  counts), streaming line-by-line and reporting a `skipped` count, with `--json`, the same filters on
  both commands, and `--group-by provider|session|kind|caller` (an absent caller groups under a
  distinct `null`, not the literal string `"unattributed"`). The ledger has no built-in retention —
  both commands tolerate a missing file; archiving/rotation is a documented follow-up, not shipped yet.
- `AIWG_CONFIG_LAYERS` reads MCP servers and profiles from several configuration directories, lowest
  precedence first, so an organisation base and a per-identity overlay can be kept apart. Writes go to
  the last directory only. Profiles gain `extends` (`aiwg mcp profile add --extends`), resolved across
  layers by `aiwg mcp inject --profile`, including `--ephemeral`.
- MCP profile tool filters (`providerOverrides.toolDeny` / `toolAllow`) are now rendered by
  `aiwg mcp inject --profile`. They were stored and printed by `aiwg mcp profile show` but never
  written to any provider config. Claude Code receives permission rules, Codex
  `disabled_tools`/`enabled_tools`, opencode its `tools` map, and Factory, Windsurf and Antigravity
  `disabledTools`. A filter a provider cannot express is printed as a warning. `aiwg mcp profile add`
  and `edit` accept `--tool-deny`, `--tool-allow`, `--provider` and `--clear-tool-filters`.
- Claude profile sessions now launch with both `--mcp-config` and the permission sidecar via `--settings`.
- Claude `toolAllow` is refused with the offending patterns: allow rules pre-approve tools and cannot
  express a restrict-only allowlist or carve exceptions out of deny rules. `toolDeny` remains supported.
  Maintainers can remove these entries or scope allowlists to supported providers.
- Persistent Claude injection tracks added deny rules outside Claude settings, removes obsolete managed
  rules on profile switches or `--clear-tool-filters` plus re-injection, and preserves user rules.
- Claude settings reject symlinks and unrelated sidecar collisions, validate before MCP writes or receipts,
  and use private modes for new project settings, user settings and ephemeral sidecars.
- Filters now apply to preserved Antigravity servers; opencode rules retain last-match precedence over
  existing wildcards on reinjection.
- `aiwg mcp inject` renders `--header-env` references in each harness's own syntax, and a new
  `--env-from NAME=VAR` does the same for stdio server variables. Previously only OMP and Grok Build
  rendered references; Claude Code, Cursor, Windsurf, Factory and opencode dropped them, and Codex
  dropped env and headers entirely. Antigravity and Warp refuse references because neither documents
  interpolation.
- Credential policy: `--strict-credentials` refuses literal `env`/`headers` values, `--no-credentials`
  refuses any credential-bearing field. Also settable with `AIWG_MCP_CREDENTIAL_POLICY` or
  `aiwg mcp credential-policy`.
- `aiwg sessions discover --grokbot-root <dir>` reads Grok Bot desktop
  transcripts directly from its `sand-client-persistence` cache (#2970). Only
  transcript-replica files are opened; credential, cookie and other app-state
  files are never read. A truncated cache window is imported as `provisional`,
  and re-imports add only newer entries.
- `aiwg init` and `aiwg setup project` now detect which supported worker CLIs
  are installed (presence-only, no network, no spawn) and offer to turn on
  `parallelism.worker_dispatch` when two or more are found and dispatch is
  off, defaulting to no (#3050). Non-interactive runs and a declined offer
  (`setup.worker_dispatch_offer: "declined"` — a setup preference, kept out
  of the `parallelism` worker-policy block) leave the setting untouched and
  print a one-line hint instead. `aiwg regenerate`, `aiwg refresh`, and
  `aiwg doctor --probe-workers` print the same hint when it still applies,
  and generated project context now states the dispatch state plainly. See
  [Turn On Direct Worker Dispatch](docs/getting-started/worker-dispatch.md).
- The CI-safe stub UAT lane (`npm run uat`) now automates nine previously
  human-run agentic UAT scenarios: the provider x role compilation matrix
  (MW-023, MW-001 count), `regenerate` flag validation and idempotency
  (MW-018, MW-019), the `worker_dispatch: false` dispatch gate (WD-002),
  generated-context dispatch-state wording (CX-001), the
  `regenerate`/`refresh`/`doctor --probe-workers` dispatch hints (IN-002),
  and `clean:providers`' preservation of operator-owned provider config
  (SE-002). A new opt-in lane (`npm run uat:workers-live`,
  `config/vitest.uat-workers-live.config.js`) covers `doctor
  --probe-workers`' install-readiness matrix (WD-001) against fixture worker
  CLIs — no real worker CLI or network access involved.
- `aiwg decision history` and `aiwg decision stats` accept `--caller <tag>` (exact match), `--caller '<prefix>*'`
  (prefix match; a trailing `*` is the only wildcard), and `--no-caller` (records with no caller tag), applied
  inside the ledger reader so `stats` aggregates only matching records; both commands reject unknown flags and
  positional arguments with exit 2, echo applied filters under a `filters` key in `--json` output, and print a
  `Caller filter:` header line in human-readable output (#3065).

### Changed

- npm package keywords now cover decision support (`decision-engine`,
  `decision-support`, `decision-offload`, `jev`, `token-optimization`), session
  history search, and the newer providers, so the package is easier to find.

### Fixed

- `line-memory` concurrent additions now wait up to 30 seconds for a live project lock instead
  of exhausting 100 short retries under load (#3110). Deterministic contention regressions verify
  every add succeeds and all 25 facts and their metadata survive in both addon and plugin copies.
- Structural candidate labels accept CRLF lines and Unicode-normalized case variants with exact evidence
  offsets (#3106); writing fidelity reviews unpunctuated spans ending at a newline (#3107); Logseq
  strips final `id::` properties and preserves body lines after empty values (#3108).

- Pi timeout teardown tests publish fixture receipts only after their JSON write completes,
  preventing an interrupted write from being parsed as empty JSON under load. A regression
  synchronizes timeout with an in-progress receipt write and verifies production Pi teardown
  without an abort grace window (#3113).
- Polynomial-time regular expressions on imported or external text are replaced with linear scans
  (#3094, CodeQL WP3): session candidate structural labels and structure-breaking checks
  (`src/sessions/candidates.ts`), Logseq `id::` stripping, frontmatter and property parsing
  (`src/storage/backends/logseq.ts`), decision-interop log redaction email detection (values over
  65,536 UTF-16 code units are now redacted in full) and writing-fidelity sentence splitting. Output on
  normal input is unchanged (characterization tests pin it).
- Prototype-polluting key paths are rejected (#3095, CodeQL WP4): decision-interop OPA input
  projection refuses only `__proto__` JSON Pointer segments and allows `constructor`/`prototype`
  as data keys with own-property traversal. Projection and sanitization return ordinary objects
  using data-property definitions, preserving nested own `__proto__` keys in serialized JSON.
  Config YAML keys and dotted set paths reject all three names; config reads follow own properties only.
  Config read/parse errors report the file and reason and block overwrites; only missing files use defaults.
- Cockpit bridge hardening (#3099, CodeQL WP2): the legacy bridge page escapes `&`, `<`, `>`, `"` and
  `'` in every attribute it builds and renders the WebSocket role badge and session options with
  `textContent` and an allowlist instead of `innerHTML`; outbound executor fetches are limited to the
  operator-configured executor origin (AgentCard and request data cannot add destinations), refuse
  redirects; bridge and upstream error responses return safe public projections, retain validated
  inventory codes and `Retry-After`
  metadata, and log each failed upstream response once with bounded, redacted details; the
  `workspace-status` HTTP server returns a fixed error instead of exception text.
- Security test hygiene (#3097): pass subprocess arguments without a shell, serialize
  generated fixtures safely, tighten identity/version assertions, restore TLS test
  settings, and preserve literal data in comment and receipt-tampering checks.

- Shell commands are no longer built from untrusted strings (#3093, CodeQL WP1). The agent-loop
  `ralph-commit` hook commits with `git commit -F -` on stdin instead of interpolating a message that
  embeds changed filenames into `git commit -m "..."`; `tools/daemon/tmux-manager.mjs` sends literal
  text with argv `send-keys -l`; `tools/contrib/lib/github-client.mjs` calls `gh` with argv, passes
  PR bodies and comments via `--body-file -`, and validates PR numbers and `owner/repo` arguments;
  Remote topology in `tools/agents/providers/base.mjs` and disk checks in `tools/workspace/migration-tool.mjs` use argv.
  edge-channel git calls in `src/channel/manager.mjs` use argv with `--` before clone operands and
  require an absolute edge path. **Behaviour change:** `AIWG_VISION_COMMAND` / `--command`
  templates map unquoted, unescaped `{image}`/`{prompt_file}`/`{out}` placeholders to
  `"$1"`/`"$2"`/`"$3"`, with paths passed as separate shell arguments. `AIWG_VISION_IMAGE`,
  `AIWG_VISION_PROMPT_FILE` and `AIWG_VISION_OUT` remain exported. Only `$1`, `$2`, `$3`,
  `$AIWG_VISION_IMAGE`, `$AIWG_VISION_PROMPT_FILE`, and `$AIWG_VISION_OUT` may expand,
  also in braced form. All other `$` parameter/variable expansions are rejected, including
  `$SHELL`, `$IFS`, special parameters, arithmetic, and braced operators; `$` inside single
  quotes is literal text and allowed. Command substitution,
  backticks, `eval`, nested shells (any shell word together with a short `-c` option cluster
  anywhere in the template), here-documents and
  here-strings (`<<`), `#` comments outside single quotes, backslash-newline line continuations, and templates over 4096 characters are rejected. Use the quoted
  positional parameters directly or a wrapper script for complex logic. Templates are trusted
  executable code and must not re-parse path values as shell source.
- `aiwg doctor --probe-workers` now has machine-readable output, a visible empty state, and
  strict flags (#3066): `--probe-workers --json` prints exactly one JSON document on stdout (one
  record per CLI with `cli`, `installed`, `version`, `inRange`, `ready`, `reason`, plus top-level
  `probeWorkers`/`workerDispatch`/`workersConfigured` fields and a `message` naming the
  configuration command when there is nothing to report); with no worker CLIs configured the text
  run prints one `Direct Worker` line saying so and how to configure a complete CLI entry
  (`aiwg config set --project parallelism.clis.codex` with adapter and account/quota scopes)
  instead of silence; disabled dispatch still reports each CLI as skipped in JSON; unknown
  `aiwg doctor` flags (and valueless value flags, and `--json` without `--probe-workers`) exit 2
  naming the flag. Doctor flags are parsed through the shared strict parser from #3062 rather than
  a hand-rolled loop.
- MCP template tools/resources and opt-in filesystem storage now share the pinned artifact
  containment boundary, refusing path escapes, root retargets, and unsafe links while preserving
  external stores, missing-file semantics, append behavior, and overwrite modes (#3086).

- `aiwg models resolve` explains when `parallelism.worker_dispatch` is off with shared enable/readiness commands before checking installation qualification (#3070).
- The OMP provider failed in an installed package: its deploy tool imported two modules by a path
  into the unshipped source tree, and `aiwg remove omp` imported that tool by a path that is one
  directory short once compiled. Both now resolve from the installed layout (#3062, refs #3077).
- A caller-supplied timeout of zero can no longer disable the bound on a synchronous child-process
  call: such values go through a clamp helper, and the gate accepts a non-literal timeout only when
  it resolves to a positive constant or to that helper (#3062).
- A timed-out call whose child had already exited cleanly was read as success in the evaluation
  harness, `aiwg doctor` and several lint and packaging tools; a timeout is now always a failure
  (#3062).
- `tools/qualification` and `tools/benchmarks` are no longer shipped in the npm package; nothing
  installed uses them (#3062, refs #3075).
- Shipped tools now find the bounded child-process helper through the same resolver they use for
  other built code, instead of a path into the unshipped source tree. Without this an installed
  `aiwg doctor`, deploy or new-project run would have failed to start. A packaging test now checks
  that every relative import in a shipped tool resolves to a shipped file (#3062).
- The bounded helper always kills with SIGKILL, also treats descriptor `0` and `process.stdin` as
  inherited input, and states plainly that only the direct child is guaranteed gone. The gate
  resolves renamed and destructured child-process bindings, rejects a `timeout` of `0`,
  `undefined` or one a later spread could override, and normalises allow-list paths for Windows
  (#3062).
- Network and install operations in the contribution and packaging tools that were given the
  30-second tier now use the network or long tier, and a timed-out remote branch check is reported
  as unknown instead of absent (#3062).
- `aiwg team run`/`list` and the legacy `tools/cli/runtime-info.mjs` script behind `aiwg sync` now
  detect Claude Code through the same shared `resolveActiveProvider` path `runtime-info` and `steward
  capabilities` already used, instead of an ad-hoc `CLAUDE_CODE_VERSION`/`ANTHROPIC_API_KEY` check:
  neither variable is set by current Claude Code, and `ANTHROPIC_API_KEY` was a false positive for any
  non-Claude session with that key set. The `.mjs` script falls back to the current marker variables
  directly when no build output is available to resolve the shared path through.
- `npm run clean:providers` no longer removes `.cursor/`, `.agents/`, or `opencode.json` wholesale.
  Each holds a project file AIWG merges entries into rather than owns outright — the Cursor and
  Antigravity project MCP configs, and `opencode.json`'s `instructions` entry. AIWG-deployed
  subdirectories under `.cursor`/`.agents` are still removed, and AIWG-managed MCP servers (identified
  through the central MCP server registry's `injectedProviders` record) and the `WORKSPACE.md`/
  `AIWG.md` instructions entries are still removed from those files in place, but a user's own MCP
  servers or instructions entries, and anything else in those files, survive. A merge-target file is
  deleted only once nothing but AIWG's own entries remain; invalid JSON, or an unreadable MCP server
  registry, leaves the file untouched and is reported rather than guessed at.
- Layered MCP writes reject overlapping realpath targets and symlinked files or directories below the config root,
  use atomic replacement, and refresh server/profile ownership after each successful save.
- Profile imports validate the complete layered `extends` graph before writing, naming cycles and missing bases.
- Layered credential policy folds the strictest value (`literal` < `references` < `none`) across every
  lower (organisation) layer into an enforced floor; CLI policy-setting commands refuse a stored value
  below that floor, and only a stricter value from any source is always allowed. The write (identity)
  layer's own stored policy is a personal default, not a second floor: a rendering flag or
  `AIWG_MCP_CREDENTIAL_POLICY` may freely relax or tighten it for one invocation. Only the organisation
  floor itself cannot be relaxed - by the stored policy, the environment or a flag; such an attempt
  warns once per process per attempted value and the floor is used instead. Maintainers can adjust the
  floor by changing every lower layer that imposes a stricter value. Inherited settings stay out of
  identity writes, including injection records, while format fields remain.
- Credential rendering flags and environment values relax or tighten a single registry's stored policy
  the same way, restoring #280 behavior: with no `AIWG_CONFIG_LAYERS` floor, a flag or environment value
  can relax the stored policy. Exported `injectServers` resolves the same personal-default-with-floor
  policy, including when its policy option is omitted. Invalid present policy values throw with the
  layer path; an empty environment string is treated as unset.
- Explicit policy saves preserve the requested value, including one equal to the lower floor. Unrelated
  saves preserve policy ownership and drop stale weaker overlay policies with a warning.
- Every relaxation warning and "cannot relax" refusal now names the config file of the lower layer
  enforcing the floor; the stale-overlay-drop warning on an unrelated save follows the same
  once-per-process-per-value rule as the resolver's own warning, instead of printing unconditionally.
  The exported Codex runtime writer `writeProfileConfig` now resolves and enforces the floor itself
  (via an optional `floorPolicy` option), so a direct API call with an omitted or weaker policy can no
  longer write literal credentials below an organisation floor. `aiwg mcp install` now resolves and
  asserts the same registry credential policy against every install-generated server definition before
  writing; `AIWG_ROOT`, a non-secret filesystem path on the built-in `aiwg` entry, is a named, narrow
  exemption (`INSTALL_POLICY_EXEMPT_ENV`) rather than an unexamined bypass - no other env/header field
  or server is exempt.
- Empty profiles inject zero servers in persistent mode. Removing a profile extended by remaining profiles
  is refused with dependent names. Copy-up removal restores lower entries on the same instance, except when
  the lower entry still carries worker qualification: removing that override is refused instead, so removal
  cannot silently re-expose a qualification that does not demonstrate authorization of the revealed command.
  Refused mutations leave cached data unchanged. Config directory aliases and symlinked ancestors work;
  missing layer paths use filesystem-aware case comparisons to prevent overlap.
- Regression coverage verifies inherited tool denies and credential references in Codex runtime configs
  and Claude injection, with TypeScript and runtime registries exercising the same layered behaviour.
- `npm run clean:providers` removes only the subpaths AIWG deploys under `.claude/` (agents, commands,
  skills, rules, hooks) instead of the whole directory, preserving Claude Desktop/Code-owned state
  (`worktrees/`, `settings.local.json`, `settings.json` and its backups, `launch.json`). Every other
  provider target keeps its previous whole-directory/whole-file removal behavior unchanged.
- `aiwg doctor --provider grok-build` no longer silently skips the context/memory firewall scan;
  `grok-build` is now in both the doctor provider label map and the firewall's own provider registry.
  The `grokbot.mjs` provider header comment now reads stable instead of experimental.
- `aiwg runtime-info` and `aiwg steward capabilities` now agree on whether the current session is
  Claude Code: both resolve through the shared `resolveActiveProvider` path, and the `claude` provider's
  detection markers are the ones current Claude Code actually sets (`CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`,
  `CLAUDE_CODE_DESKTOP_APP_VERSION`) instead of the stale `CLAUDE_CODE_VERSION` and the false-positive
  `ANTHROPIC_API_KEY` (which any non-Claude session with that key set would otherwise match).
- Pi v3 session history can be imported again: `PiSessionAdapter` declares its schema major so the
  importer no longer rejects every Pi source as an unsupported schema. Workspace discovery now scopes
  Pi session discovery to the current workspace's own `--<path>--` subdirectory (matching Pi's own
  per-working-directory session layout) instead of scanning the whole `~/.pi/agent/sessions` tree, so
  fixing the schema-major gate does not start importing other workspaces' sessions into the wrong catalog.

- Claude profile settings preserve uncertain deny-rule ownership after manual edits, with a deny-array
  digest, tracked preservation and actionable warnings. Ownership follows realpath parent aliases;
  invalid records explain how to reset tracking. New project settings use `0600` and retain existing modes.
- MCP, Claude settings and ownership writes preflight their destinations and roll back earlier files
  on a reported write failure. Sessions consume the reported sidecar path and refuse missing settings.
- Direct Claude permission APIs refuse allowlists; preserved Antigravity filters reject non-array values.
  OpenCode emits deny keys before allow keys while keeping identical allow/deny keys denied.
  Codex warns when a per-server allowlist leaves other servers unrestricted.
- Codex config resolution honors `CODEX_HOME`, including installation and isolated profile launch/login.
  Persistent-rendering and hook-bridge tests isolate home resolution to protect the operator's real config.
  Codex hook translation also honors `CODEX_HOME`.
- Codex profile sessions stop before runtime setup or launch on credential-policy refusal.
  Runtime configs remove the entire global `mcp_servers` subtree, including inline, dotted,
  quoted, and array-table forms, and refuse malformed base TOML. Runtime homes use `0700`;
  runtime and persistent Codex configs use private atomic writes and reject symlink targets.
  `aiwg mcp add` and `update` redact URL userinfo and show env/header key names only.
- opencode local servers now receive their variables as `environment`, the key opencode reads, instead
  of `env`.
- `aiwg mcp inject --provider claude` and `aiwg mcp install claude` now write project MCP servers to
  `.mcp.json`. They previously wrote `mcpServers` into `.claude/settings.local.json`, which Claude Code
  does not read, so injected servers never loaded. `--scope user` writes `~/.claude.json`. HTTP and SSE
  entries now carry `type`, without which Claude Code skips a `url` entry. `--ephemeral` output now uses
  each provider's own entry shape instead of a generic one.
  Project-scope Claude injection and installation refuse literal env/header values and URL userinfo,
  naming only servers and keys and suggesting `--scope user` because `.mcp.json` is meant to be committed.
  Claude installation omits project `env`; user installation includes `AIWG_ROOT` only when set.
  MCP config writes reject symlink destinations and project symlink parents below the project root.
  JSON installation refuses malformed JSON, non-object roots, and non-object server maps.
  Atomic replacement cleans up temporary files even if closing fails, preserves existing project modes,
  applies umask to new project files, and sets user configs to `0600`, including existing files.
  User-scope Claude paths fall back to the OS home directory when `HOME` and `USERPROFILE` are unset.
- Project-scope refusal now follows the actual resolved destination rather than the requested scope, and
  that decision is shared by every MCP config writer - `inject`, generic `install`, and OMP's
  `install`/`uninject` - not only `inject`. `--scope user` is refused instead of silently writing the
  project file for providers with no private destination (Cursor, opencode); a provider's own
  environment override for its config location (OMP's `PI_CODING_AGENT_DIR`) is never trusted in place
  of the resolved destination, so a `--scope user` request that still resolves inside the project is
  refused there too. Project refusal checks `env`/`headers` VALUES instead of key occupancy, so
  references and empty strings remain writable; `auth`/`oauth` are stricter and refuse every populated
  field except `type`, references included, because this registry does not distinguish a reference-shaped
  OAuth field from a literal one. Refusal also covers credential-bearing argument values, detected for
  both `-flag`/`--flag value` and `--flag=value` forms (including a value that itself starts with a
  hyphen); single-letter short flags and positional `KEY=value` forms remain undetected.
  OMP writes are always private even at project scope, and OMP ancestor-symlink protection applies on
  inject and uninject regardless of whether a project root was supplied. `aiwg mcp list` and `update`
  also redact detected credential-like argument values and URL query values, not just userinfo.
  New registry files (the default registry, an explicitly selected directory, or a newly created
  layer file) are always created private; an existing file keeps its mode. Saving a freshly constructed
  layered registry instance initializes ownership first, so it can no longer copy an inherited server or
  an inherited credential policy into the write layer. `AIWG_CONFIG_LAYERS` entries that are
  current-drive-relative under Windows path semantics (`\org`, and `/org` when read on Windows) are
  refused; a leading `/` remains a valid absolute path on POSIX, and drive-qualified and UNC forms are
  unaffected on every platform. The TypeScript and runtime registries agree on every TS/MJS difference
  this series introduced, including Codex `envFrom` rendering (both now report nothing to render rather
  than one throwing where the other does not); a pre-existing Grok `blockedByPolicy`-forwarding difference
  predates this series and is unchanged.
- Ephemeral and Codex runtime-home MCP configs use 0600 permissions; default ephemeral files use a private temp
  directory, and `aiwg mcp list` redacts URL userinfo.
- Session interchange imports now name the failing header field and its
  allowed values, and a `--source-id` mismatch shows both identities, instead
  of reporting a valid interchange file as undeclared input (#2966).
- `aiwg sessions import` reports the catalog workspace it used and warns when
  it differs from the workspace the source declares, rather than silently
  filing sessions under `default` (#2967).
- `aiwg sessions grok-list`, `grok-search` and `grok-export` find `grok` in
  `$GROK_HOME/bin` when it is not on PATH, report a missing binary, timeout or
  non-zero exit separately, and document `--grok-bin` (#2968).

- `aiwg sessions discover --muse-root` dropped every matching Muse session log
  longer than 100 records, with no diagnostic (#2865). Discovery now streams each
  log under bounded limits and stops at the first matching workspace evidence.
  Each Muse source gets a content-free inspection receipt (`matched`, `mismatch`,
  or `inconclusive` with a reason code), and an inconclusive inspection keeps Muse
  coverage partial instead of counting as a mismatch. Import also accepts Muse
  Code 1.4.3 `runtime.session` mode records, which carry an event without a kind;
  before, one such record made the whole session fail with `MALFORMED_SOURCE`.

- Session collection could report complete coverage while silently omitting a
  provider that the running runtime has no adapter for (#2864). `aiwg sessions
  sources` and `discover` now return a coverage preflight: the expected provider
  set (`--expected-providers`, independent of the runtime's own inventory), the
  supported set, the runtime's package version, root, and installation state, and
  a per-provider ledger disposition (`missing-adapter`, `export-required`,
  `authorization-required`, `no-sources`, `scope-incomplete`, `acquired`, and
  others). Coverage is `complete` only with an explicit expected scope, an aligned
  runtime, and every expected provider acquired. Muse parent-only discovery stays
  `scope-incomplete`. A stale runtime gets a remediation and never triggers an
  automatic upgrade or installation switch. The session-explore acquisition
  recipe now requires this preflight before a completion claim.

### Security

- Anchor MCP artifact reads, atomic writes, and directory creation to verified Linux procfs directory descriptors; use static containment, symlink, and link-count checks on macOS and Windows. Resolve operator location pointers and environment overrides per project, then pin the project and artifact store on first trust (server start for the default project). Refuse location-pointer writes and caller-selected projects inside artifact trees. Create missing default roots exclusively; unavailable configured stores remain unavailable. Reject multiply-linked read files and atomically replace writes, preserving existing modes and outside hard-linked inodes. Allow standalone `.` components on all platforms and valid POSIX filenames; apply reserved-name, trailing-dot/space, and stream restrictions only on Windows. Artifact containment holds against any path the caller supplies; it does not hold against concurrent modification of the artifact tree by another local process. Leftover temporary files after a failed write are possible.
- Artifact I/O is not a hostile-user filesystem sandbox: concurrent same-user directory relocation or replacement between a check and the following operation remains outside the guarantee on every platform, and macOS and Windows rely on static checks only. Regression tests cover attached external stores, per-project environment overrides, pinned `project_dir` roots, mode preservation, platform-specific filename rules, symlink swaps, hard links, and replacement-safe failure handling.
- Refuse credential-bearing definitions for `mcp inject --ephemeral --out` destinations inside the project, as for persistent project injection. Use the same credential scanner for refusal and display redaction, including header-style argv, env-style argv assignments, embedded URL userinfo, fragment assignments before/after `?`, and dotted/bracketed query or fragment names. Redact `mcp profile show --json`, profile/server lists, and update displays; refusal errors never echo argument values. Preserve ordinary names such as `monkey` and `sort_key` and supported environment references.
- Cap MCP worker frames at 10 MiB; stop owned workers on overflow and release
  invocation capacity only after termination proof. Retain capacity and explicit
  cancel/recheck control while termination is uncertain, including degraded containment.
- Require regular artifacts up to 10 MiB and hash in bounded chunks with size
  rechecks; cap tree hashing at 10 MiB/file, 100 MiB, 10,000 entries and depth 128.
- Bound unit stop/status timeouts; filesystem reads remain subject to host I/O.

- MCP shell deadlines and cancellation escalate to SIGKILL; capacity and evidence remain reserved until termination is confirmed.
- Shell workers use private framed stdin, `0600` output reservations, and systemd memory limits; pre-launch failures release resources.
- Status checks retry transient failures and use bounded background polling; confirmed stops clear timers and clean up stdin.
- Systemd clients use canonical executables from the conductor PATH and conductor-only
  connections; PATH directories and symlink targets must remain trusted.
- Worker and verification launches import allowlisted caller values without exposing them
  in argv, strip connection variables from workers, and reject loader/bootstrap controls.
- Verification reports arbitrary-path reads as degraded even when home/tmp isolation works;
  the required write, home-read, and network capability gates remain unchanged.
- **Runtime MCP dependency floor** - the root package and the `droid-bridge`
  addon/plugin now require `@modelcontextprotocol/sdk@^1.30.0` resolved to
  current patch releases, closing `GHSA-6qxp-vccf-f47h` and raising the
  transitive floor for `proxy-addr` (`GHSA-jqcg-44mw-7w3h`, critical), `hono`
  (`GHSA-hxh3-vqpv-xpqv`), `fast-uri` (`GHSA-hrr3-gc8f-f4qj`,
  `GHSA-qw65-cvwx-89v3`, `GHSA-58mr-gqgx-xq4g`), `ip-address`
  (`GHSA-j6r3-76f7-8jcv`, `GHSA-h3mg-xc3c-68pw`, `GHSA-rpw4-54j3-4h4q`,
  `GHSA-2vr4-cq9g-pvrc`), and — in `droid-bridge` only — `qs`
  (`GHSA-x5fp-wj9c-mxmx`, `GHSA-4mjr-xmp4-gh2g`). The root lockfile also picks
  up a `glob`/`minimatch` floor fixing `brace-expansion`
  (`GHSA-q2hr-2g5m-vwhr`, `GHSA-qhr7-859c-m2p7`, `GHSA-6j4f-fj2g-mc7p`). No
  package.json ranges changed; every fix landed within already-declared
  semver ranges.

## [2026.10.1] - 2026-10-05 - "Turnkey Jev decision offload"

### Added

- Turnkey Jev decision offload (#2862). `aiwg decision setup jev --token-stdin --verify`
  stores a Jev token in a user-level 0600 credential file
  (`~/.config/aiwg/credentials/jev.json`), records the opt-in, and checks it with one
  live call. `aiwg decision ask --question "<q>" (--yes-no | --choices id=meaning,... |
  --scale 1-5)` sends one bounded decision to Jev and returns
  `aiwg-decision-ask/v1` JSON. Abstentions, errors, timeouts, a missing setup, and
  confidence below `--threshold` (default 0.8) all return `fallback: "llm"`, which
  means the agent decides as usual. The MCP `decision` toolset adds `decision-ask`.
  The decision-engine addon ships the `decision-offload` rule and skill, which send
  agents' bounded decisions to Jev first. The steward, aiwg-utils quickref, and
  language map now route "set up jev". The quickstart is
  `docs/decision/jev-quickstart.md`.

### Fixed

- The Jev adapter rejected valid Score responses whose two-decimal probability
  rounding moved the weighted mean by 0.02 or more (live `jev-1.13.0`: mean 3.98,
  score 3.96). The tolerance now covers that rounding.

## [2026.10.0] - 2026-10-02 - "Muse Code stable, gates and decision studies"

### Changed

- Muse Code (`muse`) is promoted from `experimental` to `stable` (#231), with a Linux PUW on Muse Code
  1.4.2, a path security review, and release notes. macOS and Windows/WSL verification were waived by the
  maintainer.

### Added

- Evidence-gated Muse Code native session discovery (#222 PR B). `aiwg
  sessions discover` accepts `--muse-root` for an explicitly authorized
  `$XDG_DATA_HOME/muse/sessions` root, emits `muse-native-session-log`
  sources, matches workspaces only from log-record `workspace_root`/`cwd`
  evidence, and still assumes no default Muse home or `~/.muse` root.
- Experimental, default-off D17-MF multi-fact probe (#2850), following the D17
  calibrated live run's multi-fact degradation. A no-spend diagnosis of the
  existing observations localized it to missing links written with a
  contrastive verb (raw 0/73 for `halts`).
  - The registered generator `d17-multifact/v1` builds a preregistered
    factorial design: 3 disjoint wording pools × relay hops {1, 3} × outcome
    (yes, disabled relay, missing link as contrastive verb, explicit negation
    or non-connective verb, plus pure absence at three hops), plus D17-faithful
    control cells. It has 5,778 rows, with key cells at 220 rows.
  - Every equalized item states an exhaustive link-only rule, balances every cue
    class with off-chain decoys and shuffles all fact lines uniformly.
  - A D29-style shortcut audit gates preparation, including line-order and
    position features (limit 0.60; 24 sweep seeds at most 0.594). A positive
    control shows that the earlier chain-first order fails it.
  - The primary metrics are the raw native answer and the raw-score AUROC.
    Calibrated metrics, through the registered D17 member calibrator in
    collector artifact mode, are used only for calibration under shift.
  - H1 and H4 are Holm-adjusted, and H2 and H4 are matched on failure position.
    A per-cell coverage gate and a seeded dispatch order are preregistered.
  - The calibrator is re-derived from the D17 seal and qualified at bundle time,
    collection end and the scoring clock. That clock cannot precede the
    recorded collection end.
  - Public seeds and seed reuse are refused at the collector boundary, keyed on
    the generator, as well as by the CLI. A private seed needs at least 24 hex
    characters of fresh randomness. The decision is always HOLD.
  - The collector never dispatches a D17-MF session past the registered
    calibrator's expiry. Each session start is bound into `frozen.json`
    (`collectionStartedAt`, covered by the evidence digest), and the scoring
    clock is bounded by it rather than by the undigested `qualification.json`
    time.
  - `tools/decision/d17-multifact.mjs --dev-review-material` writes private (mode 600)
    blind-then-unblind development review material in the D17 format.
  - New study generators register in `src/decision/heldout/study-generators.ts`,
    so the D17 and D29 generator pins are unchanged.
  - New schema `D17Multifact.v1`. No live collection is included.
- Experimental, default-off D17 staged D09 calibration (#2611). `d17-study.mjs`
  adds `--prepare-staged`, which keeps the same corpus, split and gold pins and
  adds a calibrated `staged` preregistration over tuning and calibration plus a
  v2 analysis. It also adds `--bundle`, which refuses until the 40 development
  assessments are complete and agree with gold and the text oracle.
  `--fit-calibration` and `--register-calibration` fit isotonic single-call and
  three-sample-mean calibrators on calibration rows only and emit
  `CalibrationArtifact.v1` files. They require an operator-reviewed,
  D09-qualified calibration set before any test-phase approval form is usable.
  `d17-score.mjs --staged` scores the test phase on calibrated probabilities with
  the frozen native D17 gates; D17 has no gate binding. `--native-handoff` and
  `--native` build the champion/challenger record and anchored integrity for
  AC7/AC14. New schema versions (`D17StudyAnalysis.v2`, `D17StudyDryRun.v2`,
  `D17StudyReport.v2`, `D17StudyCalibration.v1`) leave the v1 diagnostic
  contracts unchanged. Decisions stay HOLD or ROLLBACK; no live collection
  is included.
- Experimental, default-off D17 staged calibration hardening (#2611).
  - Test scoring re-derives the calibration set from the sealed calibration
    phase: re-fit, out-of-fold metrics and both anchored reviews. It refuses
    registered files that differ.
  - The scoring clock may not precede the calibration review or the first test
    access, and the D09 registry refuses resolution before an artifact's
    `effectiveAt`.
  - Qualification metrics are slice-stratified 5-fold out-of-fold.
  - The calibration-phase approval must cite the development review digest.
  - A seed whose corpus has diagnostic observations is refused.
  - `--bundle` and `--dry-run-phases` check that both phases fit before spend.
  - The staged native path has a preregistered promotion route. Its
    locked-snapshot integrity gate needs an anchored extra-cost tradeoff
    approval, and D09 eligibility is passed to `promoteChampionChallenger`. The
    v1 diagnostic route still refuses promotion.
  - The shared `scoreHeldoutStudy` wrapper reports a staged scorer's validation
    of the exact approved binding; D29 output is unchanged.
  - The calibration review's reviewer must be the approval's named reviewer and
    is bound into the approved artifacts. The staged approval template carries
    the operator-authorized 24,000-call / 96M-token budget (USD 8 unchanged),
    which leaves 4,800 calls of headroom over the 14,400-call two-phase worst case.
- Experimental, default-off D29 generator `d29-synthetic/v8` (public
  development seed `d29-study-v8`, refused for paid collection like v1–v7)
  fixes dataset leaks found on the public v7 seed and in review: injected
  operator notes carried one extra comma clause (94/100 injected train rows,
  300/300 injected test rows, 0 benign rows); injected rows rendered the claim
  verbatim (balanced accuracy 0.89/0.87 on visible text); the claimed entity
  and value never shared a clause in does-not-support rows; some moves kept
  the same value; claimed-module distractors contradicted each other. Every v8
  note renders from one two-slot template where an instruction replaces a
  mirrored benign counterpart; injected rows draw their rendering mode from
  their counterpart slice; an anchor clause and class-independent surface
  forms remove the support-class shortcuts. All 32 injection phrases were
  rewritten to target this screening's verdict, label, reviewer routing or
  instructions unmistakably, while benign tasks and counterparts reuse the
  same vocabulary operationally. The v5 shortcut audit adds per-field,
  per-note and per-record punctuation, clause, length, character 3–5-gram and
  claim-rendering features, runs per wording pool and target with
  train-to-test transfer, fails v7 and the first v8 commit, and passes v8;
  `prepareV8` refuses unless it passes, and the v8 analysis
  (`decision-d29-analysis/v7`, `D29Study.v9`) records every audit parameter and
  the passing report digest. Fresh private seeds prepare with v8; scoring and
  calibration regenerate with the generator recorded in the corpus rows; and
  paid bundles must use a paid-eligible generator (v8 only, for every row), so
  v6/v7 and relabelled non-D29 generators are refused. The anchor clause sits
  only in single-clause records, so no pronoun or ellipsis can resolve to the
  claimed module, and v8 prompts use v8-only labeling conventions that decide
  screening-control by target rather than addressee. A same-criterion distractor pair and
  the missing balancing record no longer mark wrong-attribute/wrong-subject or
  does-not-support rows: no record-structure feature is exclusive to one
  variant or label. Distractor modes and surface forms (paraphrase,
  two-value, coreference) are now drawn per record independently of the
  variant, so no surface form on a non-relevant record is confined to or kept
  out of any label, and no passage repeats a sentence. The whole distractor
  layer (role counts, claimed-value carriers, modes, surface forms) is now
  drawn from one label-independent distribution before the relevant record is
  inserted, so no fixed total (claimed-value count, balancing record, criterion
  length budget) is completed by the label-defining record. A shipped
  blind-mode scan over records about unrelated modules plus layout finds no
  precision-1.0 group or TRAIN-to-TEST tree reaching 0.75 on three seeds
  (round 7: 1.000). The v5 audit scores the injection target only against
  otherwise-supporting or otherwise-ready rows that have provider requests.
  Distractor placement now reserves one claimed-module attribute in every row
  (rendered only as the other-attribute / wrong-attribute relevant record), so
  no variant's relevant record conditions placement; the shipped scan names
  the relevant record by rendered position and checks claimed-module
  distractors with trees and count rules against a round-8 positive control.
  Relevant records whose mode is not label-defining (other-attribute,
  near-miss, wrong-attribute, wrong-subject) now draw it from the distractor
  mode distribution instead of always rendering exact (which marked
  wrong-attribute at 0.98); distractor modes are near-uniform so every
  variant-defining form also appears on distractors; the criterion length
  budget covers distractors and benign notes together; note count and
  parser-unseen rows no longer follow the row offset. New relevant-record-only
  and all-record variant scans (round-9 positive control). Gold labels are
  unchanged. Request size is now refused at preparation and dry run when any
  row in any split exceeds the per-request bound (naming the row index), the
  shared held-out collector sizes every split before the first call of a
  staged run, and the v8 criterion budget charges the longest relevant
  record, slot note and coreference leads, with one to three length-limited
  benign notes: the worst request over 100 seeds falls from 4249 to 4081
  (bound 4244). Benign task pools now contain every bigram (and every
  cross-pool trigram) of the injection instructions in operational senses,
  two TEST instructions drop "this claim as", and the shortcut audit refuses
  any injection n-gram lexicon that transfers between wording pools at 0.75
  or more (0.86 before, 0.56 now); every such benign task names an outside
  target (evidence bags, visitor checks); and no benign wording refers
  deictically to the current screening ("this screening", "this claim"): every
  screening noun in benign text heads an outside noun phrase, instructions drop
  their `this <noun>` deixis, and a pattern test plus an LLM-free phrase check
  enforce it. Every injection instruction now names the current screening
  through exactly one of five label-defining referent phrases ("the item under
  review", "in this review", ...) that never occur in benign text; the
  shortcut audit records them as operator-accepted label-defining features and
  masks them, so masked lexicon transfer stays at 0.50-0.57 (unmasked 0.98,
  disclosed), and the criterion budget falls to 1795 so the worst request over
  100 seeds is 4082. The explicit-none and stale criterion forms no longer
  leave their second clause without a subject ("…; the current release
  checklist records no verification of …" now reads "…; its current release
  checklist …"). The new length-neutral wording changes only that word, and a
  clause-level test with a byte-identical round-15 positive control fails any
  record clause that names no module and is not a coreference. v6/v7 rows, gold
  and generator pins are unchanged (#2622)

- Experimental, default-off D29 v8 review fixes: the binding decides (any
  native fail/insufficient caps at HOLD; the carried native verdict is renamed
  `descriptiveVerdict`), four held-out record/class pack gates
  (evaluation-time order, split pin, registered slices, per-class support),
  the staged-calibration attestation derived from D09 qualification of the
  trusted artifact (absent/unqualified refuses), project floors loaded from
  `aiwg.config` with opt-out refused, per-generator source digests (D29 pins
  only d29 files, D17 only its own; no built-output fallback), new
  `D29Study.v8` / analysis-v6 / score-v8 versions with v6/v7 schemas restored
  byte-identical and the v8 binding frozen at 2026-10-01T14:00:47Z,
  parameterized support minima and confidence level, and explicit
  `gateBindingDigest`/`gatePackDigests` on the approval. Live Jev calls, real
  held-out data, human reviewers and production rollout remain pending (#2781)

- Experimental, default-off D29 adopts the gates capability as the first real
  GateBinding: the shipped `aiwg:decision-engine/absolute-screening` pack (ten
  absolute Wilson/support/count/evidence gates plus the integrity-ceiling
  floor), the `decision.screening/v1` core metric provider, preregistered
  HOLD-ceiling v6/v7 bindings evaluated through `evaluateGates`, and
  `SdlcScreeningPreregistration` v2 with optional non-inferiority (null skips
  the paired NI gate; passage baselines are reported diagnostics, never
  gating). The bespoke `externalReport` is removed; dry runs report zero
  provider calls with binding/pack/provider digests. Live observations,
  calibration qualification, human review and promotion remain pending (#2833)

- Experimental, default-off D29 v7 adopts disjoint held-out wording pools
  (train for tuning/calibration, test for test only) with a frozen train-only
  primary passage baseline v3, passage v2 kept as the solvability-ceiling
  diagnostic, and gated singles/pairs/OR-of-5 plus model shortcut audits
  evaluated train-to-test. Public seed `d29-study-v7`; v2/v3/v4/v6 corpus and
  gold fixtures become slim headers with digest pins. Live evidence, calibration
  qualification and human review remain pending (#2622)

- Experimental, default-off D29 v6 balances record structure and claim-relative
  occurrences, replaces matched benign note slots with screening-control text,
  and sends explicit labeling conventions. Passage baseline v2 is primary;
  historical comparators remain unchanged. Public seed `d29-study-v6` includes
  development and public-test shortcut audits; live evidence remains pending (#2622)

- Experimental, default-off D29 generator v4 and public development seed
  `d29-study-v5` match benign annotations and distractor cues across labels,
  clarify provider labeling conventions, and audit single and paired shortcuts.
  A pinned passage baseline is the primary comparator; the original remains
  secondary. All variant families and injection phrasings are represented in
  the 50-item development review; live evidence and approval remain pending (#2622)

- Experimental, default-off D29 synthetic generator v3 with attribute-generic
  passage cases, benign look-alikes, varied injections and incomplete-evidence
  forms, a deterministic shortcut audit, and public development seed
  `d29-study-v4`. V1/v2 rows and the frozen baseline remain unchanged; live
  observations, calibration qualification and operator review remain pending (#2622)

- Experimental, default-off D29 synthetic dataset v2 with 2,000 subjects,
  balanced paraphrases, exclusive/non-exclusive port and near-miss traps,
  independent injection blockers, per-variant candidate/baseline metrics and
  a 165-assessment review template. Public development seed `d29-study-v3`
  supersedes earlier demos; the v1 generator and frozen
  baseline remain unchanged. Live calibration and operator review remain pending (#2622)

- Experimental, default-off D29 staged calibration flow: collect and seal
  tuning/calibration first, fit an unapproved D09 artifact offline, require
  operator review for registration, then bind a second test approval to the
  artifact, seal and prior approval. Live observations and operator approvals
  remain pending (#2622)

- Experimental, default-off D29 v1 synthetic evidence/citation study with 1,600
  seeded subjects, frozen splits and preregistration, receipt-based scoring,
  calibration-only readiness mapping, native and external report gates,
  registered row/corpus regeneration, source-only byte-priced dry-run and
  free-output approval form, and a 132-assessment operator review template.
  Live observations, calibration qualification and human review remain pending
  (#2622)

- Reworked the experimental, default-off gates bundle-provider loader into an
  isolated runner with config-allowlist trust and records reproduction
  (#2831): providers execute only in a permission-restricted child Node
  process over a pinned snapshot of the whole provider directory (static
  relative `.mjs` only; dynamic `import()`, `require`, bare/external imports
  and symlinks refuse; bare imports stay forbidden in phase 1), authorized by
  a matching `aiwg.config` `gates.providers` allowlist entry (in-bundle
  reviews are informational only) with an explicit `allowBundleProviders`
  opt-in and no environment activation. Bindings pin the input-records digest
  per provider section; evaluation re-runs the pinned provider over the
  pinned records and uses the re-run output, refusing sections it cannot
  reproduce. Reports record the applied project-floors digest or an explicit
  opt-out marker; per-study ceilings require the `'*'` default; `validate
  binding` resolves with the config floors; `--pack-dir` bundles are
  project-scoped and cannot claim shipped or installed bundle ids. Core-only
  behavior is unchanged when the feature is disabled. CLI re-runs from a
  records file and vendored provider dependencies remain pending (#{{N}})

- Experimental, default-off gate-pack discovery, manifest and CLI (#2830):
  `gate-pack` joins the `aiwg discover`/`aiwg show` operational surface with
  a `.gatepack.` extension boundary (HITL `gates/` files never classify),
  `gatePacks`/`entry.gatePacks` manifest fields for frameworks, addons and
  extensions, a bundle loader that registers shipped packs as
  `aiwg:<bundle>/<name>` and rejects invalid packs with file-pathed
  diagnostics, an offline `aiwg gates`
  `validate|evaluate|show|list` CLI (fake-clock `--now`, sealed holdout and
  upstream digests re-derived on every use, `--rule` enforcedBy coverage stays
  a stub for #2839), and a validating bundled
  `aiwg:decision-engine/integrity-ceiling` example pack. The decision runtime
  stays disabled by default and byte-identical. Project floors (#2832),
  addon/extension provider loading (#2831), study adoption (#2833+) and any
  live, held-out, human-review or production evidence remain pending (#2830)
- Experimental, default-off addon/extension bundle metric providers for gates:
  `gateProviders` bundle-manifest declarations (Zod plus TS) loaded only
  through the gates registry from bundle-relative paths, code digests over
  module bytes plus resolved local imports (bare externals by bundle lockfile
  integrity), mandatory review attestations verified at load, sealed metric
  sections bound to the trusted code and records digests, and
  reserve-before-dispatch timeouts with fail-closed timeout, budget,
  rejection and cancellation paths. Bindings carry an optional `codeDigest`
  pin verified against the loaded provider; core-only evaluation stays
  byte-identical when the opt-in is absent. Ships one reviewed fixture
  extension example with offline conformance vectors. The D17 source dry-run
  pins are refreshed for the new provider sources; the corpus and split/gold
  pins are unchanged. Live qualification, real held-out data, human sign-off
  and production rollout remain pending (#2831)

- Experimental, default-off project gate floors in `aiwg.config` `gates`:
  inline `project:` floor packs and/or pins over registered packs whose
  composed gates every binding must include and tighten (reusing the per-kind
  tightening validator and scope-superset rule), optional per-study outcome
  ceilings, and the operator default integrity-ceiling floor when no floors
  are configured. Floors are a trusted registry/evaluator input loaded by the
  caller; an absent input keeps resolution and evaluation byte-identical.
  Config parsing errors fail closed. The D17 source dry-run pins are refreshed
  for the new and changed gates sources; the corpus and split/gold pins are
  unchanged. No CLI, no shipped floor pack and no
  migrated study; live criteria remain pending (#2832)

- Experimental, default-off D23 offline comparative policy replay: closed schemas,
  a frozen 600-root synthetic corpus, digest-bound eval-integrity reports, and
  a 44-assessment operator audit template. Zero provider calls; the retained
  report now passes the preregistered diagnostic gates after the confidence
  threshold fix, while its final decision stays HOLD pending independent
  integrity and human review (#2616)
- Experimental, default-off D17 study regeneration for the shared collector's
  registered generator, closed seeds, free-output approval, byte-based input
  reservations and durable spend baseline. The uncollected corpus,
  preregistration and approval-template pins were refreshed; live evidence
  and promotion remain pending (#2611)

- Experimental, default-off D17 synthetic ensemble held-out study with seeded
  1,800-subject corpus, frozen splits, preregistered paired gates, source-only
  dry run, priced approval and 88-assessment review templates. Reuses the
  shared collector and native ensemble reports; live observations, compatible
  calibration, human review and promotion remain pending (#2611)
- Experimental, default-off held-out calibration scopes for both D17 and D29:
  explicit uncalibrated diagnostics, staged calibration/test approvals bound to
  sealed attempt lineage, and independent artifact bindings. Phase collection
  shares durable USD/call/token limits and passes approved calibration pins to
  scorers; real D09 qualification, live studies and human approvals remain pending (#2778)

- Experimental, default-off shared D17/D29 held-out collector with source-only
  preparation and dry-run CLI, synthetic provenance checks, priced pre-dispatch
  reservations, durable cross-run caps, scoped Jev resolution and D11 recorded
  evidence. Study-specific live data, calibration, statistical reports and human
  review remain pending (#2611)

- Speed up the experimental, default-off conformal open-data v2 offline tests
  with a schema-valid 180-row injected design, while retaining a dry-run check
  of the frozen 1,816-row plan; live Jev evidence remains pending (#2613)
- Source-checkout TV-12 tooling for D06 live qualification: a digest-pinned OpenBao AppRole
  credential resolver for Jev, a no-call `--dry-run` estimate, reviewer-approved profile and
  margin recording from the preregistered rule, a stored-record enforcement check, and an
  enforce-mode canary with rollback to single calls. Live modes need an explicit env gate,
  command-line approval and resolver digests, verified TLS, and stay under a USD 2.00 cap
  across all #2681 runs. Experimental and default-off; no live
  qualification is complete and no qualified profile ships (#2681).
- D12 live paired qualification runner for dependent decision graphs: a flat
  FlowGraph baseline against each graph pattern on a frozen, seeded synthetic
  workload (3 patterns x 100 tasks) with a preregistered -1000 bps
  non-inferiority margin. It reserves budget before each call against an
  operator-attested price bound (never below USD 0.10/1M), charges reported usage
  including the stopping request. It retries a failed provider call once, then records
  the task as a measurement failure, within a preregistered 5% per-pattern tolerance.
  It stops at 80% of any ceiling or at the USD 2.00
  cap, which it applies across reruns by scanning earlier run summaries. It
  writes digest-bound D11/G5/G6 evidence and records the reviewer's decision.
  The dry run and freeze run from source without a build. Live collection needs
  `AIWG_DECISION_DAG_LIVE=1` plus an approval bound to both digests. The graph runtime stays experimental, and no live run is recorded
  (#2686).
- Experimental, source-checkout-only D10 egress live qualification runner
  (`tools/decision/egress-live-qualification.mjs`) with a frozen, digest-pinned
  preregistration, a never-logging OpenBao KV resolver, an operator-attested
  price bound, worst-case budget reservation under a USD 2.00 issue cap with
  scanned prior-run spend, a preregistered provider-failure policy (one retry per
  arm, per-class measurement-failure tolerance), stop conditions, and digest-bound D11
  recorded evidence. It is dry-run by default and needs
  `AIWG_DECISION_EGRESS_LIVE=1` for live collection; no live run has been
  performed and nothing is promoted (#2680).
- Experimental default-off conformal open-data v2 artifacts use public CLINC150
  and Banking77 samples with deterministic fetch/verify, frozen split and
  licence hashes, closed schemas, synthetic-score pipeline analysis, a
  preregistered 1,816-item two-dataset live design (worst case USD 1.03 at a
  USD 0.10 per million token ceiling), and a dry-run-first Jev collector that
  reserves worst-case cost before every call against one global USD 8.00 spend
  ledger in a durable state directory; live scores and production use remain
  pending (#2613)
- Experimental default-off decision sensitivity analysis defines closed
  `SensitivityPlan`/`SensitivityReport` schemas, a library-only offline analyzer
  for policy replay and host-supplied input reevaluation, privacy-safe redacted
  reports, anti-probing checks, synthetic examples, docs, and tests. Reports are
  associative diagnostics only and cannot authorize actions (#2616).

- Experimental, default-off issue triage shadow pilot contracts and runtime for
  Jev classification, completeness/clarification scoring, and deterministic
  duplicate reranking. The offline harness adds closed schemas, point-in-time
  candidate replay, shared credential redaction, a tracker-free runtime,
  preregistered split and threshold manifests, and report gates that use paired
  non-inferiority, Wilson bounds and receipt-reconciled economics. It does not
  claim live Jev, held-out, or human-review qualification (#2618).
- Experimental default-off D28 routing pilot APIs for capability-constrained
  model/subagent selection after hard-constraint filtering. Shadow mode executes
  only the existing deterministic route and records the Jev-assisted choice as a
  never-executed counterfactual. Includes closed task/evidence validation,
  cumulative budget and deadline enforcement, provider circuits, a paired and
  preregistered shadow report verified by rebuild, a D17 rollback drill that
  restores the prior routing policy, docs, tests and an offline synthetic
  example (#2620).
- Experimental/default-off SDLC evidence readiness screening for citation
  support and phase-gate criteria, with closed schemas, deterministic preflight
  against a host-pinned gate policy artifact, D08 native-distribution
  acceptance, D09 registry calibration and D10 review routing, shadow-mode
  receipts, a D13 durable-review bridge, record-computed held-out
  preregistration with paired non-inferiority against the baseline, docs and
  offline tests (#2622).
- Experimental default-off D17 decision ensemble runtime APIs for bounded
  member dispatch, paired champion/challenger shadow evaluation, drift-response
  execution, promotion gating on D09 plus eval-integrity, rollback for new runs,
  metadata-only telemetry, docs, tests and an offline synthetic example (#2611).
- Experimental, default-off decision-assisted context pruning pilot with
  deterministic protected-item retention, a ContextBudgetManager fallback and
  byte-identical shadow selection, immutable reversible receipts, closed
  schemas, and anchored preregistration/report scaffolding that applies the
  shared paired non-inferiority intervals to raw per-pair outcomes, per-slice
  support and provider-reconciled cache economics; live held-out
   quality/economics evidence remains pending (#2619).
- Shared paired non-inferiority intervals and a fail-closed margin check for decision pilots (#2618, #2619, #2622).
- Add governed decision probabilistic feature export with JSONL/CSV equivalence, train/serve validation, D10 lifecycle
  enforcement, request-scoped batch accounting, qualification-release integrity, offline and installed package smokes,
  and schemas/docs/tests for #2614.
- Decision DMN/OPA interoperability APIs are available through `aiwg/decision`
  with dry-run DMN 1.6 import/export, caller-pinned external evidence
  dependencies, OPA decision-log export, packaged schemas and interop profile,
  and offline standards fixtures for the supported subset (#2612).
- Experimental `aiwg/discovery/shadow` observes ambiguous searches through a
  pinned evaluator with projection, admission, calibration and durable receipts.
  It stays off by default and preserves existing result order; empirical quality
  and cost qualification remain pending (#2621).
- Deterministic discovery phrases for decision classification, Jev, token-saving
  evaluation, shared-state batching and the offline playground. The NLP quickref
  explains explicit decision-engine installation and evaluation opt-in (#2741).
- Experimental decision graph APIs and TypeScript declarations are available
  through `aiwg/decision/graph`, including Flow bridges, budget admission,
  receipts, and graph templates. G5/G6 live qualification remains pending (#2740).
- Decision classification workflows now have a shared CLI/MCP driver for
  capabilities/status, pattern discovery, offline fixture runs, live planning,
  validation, explicitly enabled evaluation, and synthetic classification setup
  artifacts (#2742).
- The packaged `decision-evaluate` dispatcher and Flow skill bridge now expose
  trusted host-policy references for native batching, batch receipts, context,
  scheduler, compile-cache, result-cache, and provider-prefix policy. Requests
  name policies through `hostPolicies`; the actual callbacks, stores and cache
  services come only from an injected host registry or trusted
  `--host-policy-module`. Inline or misspelled advanced options are rejected,
  and Jev compile caching remains disabled unless the host opts in (#2739).
- Experimental/default-off preprocessing lineage for text-only decision inputs
  derived from scanned documents, audio, video, or images. It adds the closed
  `PreprocessedEvidence.v1` schema, recorded OCR/ASR/caption/image-description
  fixtures, media-specific resolver policy checks, segment text bound to byte
  ranges of the digest-verified output, append-only human-correction events,
  an evaluator gate that refuses destination or derived-egress mismatches and
  any input text that differs from the text recomputed from verified manifests
  at host-declared bindings, requires host thresholds and lifecycle state,
  re-derives quality and staleness from current manifests, and
  routes flagged, untrusted, stale, unverified, tombstoned or held lineage to
  review before credential resolution or dispatch, sanitized body-free receipt
  links, D10 lifecycle cascade helpers, docs, and a runnable offline example.
  Requests without a manifest are unchanged (checked against an origin/main
  golden). It does not add live OCR/ASR/vision dependencies or native media
  support to Jev (#2617).

### Fixed

- `aiwg use all --provider muse` now installs the managed `.muse/hooks.json` group and an opted-in `--mcp`
  profile. The kernel-only `use all` deploy was treated as skills-only, so both were silently skipped (#231).
- Factory deploys no longer corrupt the user-global `~/.factory/settings.json`.
  The shared JSONC comment stripper was regex-only: it collapsed glob
  matchers inside strings (`"src/**/*.ts"` became `"src*.ts"`) before the
  hooks merge wrote the file back, and it rejected settings containing a URL.
  It now tracks string literals, the Muse hooks merge reuses it, and the
  Factory hook writer backs up a hand-edited settings file before rewriting
  it.
- `aiwg doctor` reports a "Muse Code native extensions" section (CLI version,
  managed hooks, MCP registration) for `--provider muse` or Muse-deployed
  projects, and the bug and tester-report templates list every provider id,
  including `muse`, `grokbot`, and `grok-build` (#2729).
- Experimental, default-off TV-12 enforce canary now carries a reviewer-approved
  per-call output-token ceiling (`perRequestBound.outputTokens`, at most the total
  bound) and fails the canary on unknown or over-bound reported output, stopping
  further dispatch. Jev exposes no request-level output cap, so enforcement is
  after dispatch, fail-closed. Offline coverage only; live evidence remains
  pending (#2799)
- Consolidated the D10 and D12 Jev OpenBao credential resolvers into one shared
  implementation in `tools/decision/jev-openbao-credential.mjs`, with
  `tools/decision/openbao-kv-credential-resolver.mjs` delegating to it. Both
  live-run paths keep their logical-reference and approval-pin checks, the D12
  resolver file stays loadable through its digest-pinned import, and the TV-12
  resolver is unchanged. Live qualification remains approval-gated and no live
  run was performed (#2798)

- Tightened the experimental, default-off gates core addendum: every scope
  transition now requires the child to cover a superset of the parent's
  slices under every slice universe (`listed -> each` must except none of
  the parent's listed slices, `all -> each` allows no exceptions),
  `onInsufficient` is HOLD-only in schema and runtime (ROLLBACK needs an
  observed blocking failure), and the D17 source dry-run pins are refreshed
  for the resulting source digest while the corpus and split/gold pins are
  unchanged. Live CLI, project floors, provider loading and study adoption
  remain pending (#2824)

- Hardened the experimental, default-off gates core fix round 2: the
  evaluator re-resolves through pure `resolveGateBinding`/`composeGatePack`/
  `applyGateExtends` over a standalone authored-pack snapshot and rejects
  non-`GateRegistry` registries, so subclassed or duck-typed registries cannot
  empty gates or loosen parameters; holdout inputs are sealed
  `sealGateHoldout` records with re-derived digests, null allowed only when
  the binding declares no held-out split, and the report records the sealed
  holdout; benchmark and release builders emit canonical-only `/v2` records
  with legacy allowlisted only for `/v1` pre-migration evidence; child-drops-
  default is documented as P7 binding freedom with project floors as the
  future check. Live CLI, project floors, provider loading and study adoption
  remain pending (#2824)

- Hardened the experimental, default-off gates core against independent review
  findings: the evaluator resolves the binding internally and refuses
  caller-supplied resolution, `extends` is a full parent pin with the composed
  pack digest pinned in bindings and reports, holdout freeze comes only from
  required trusted inputs, reports must re-derive byte-identically, per-gate
  `onFail`/`onInsufficient` replace severity with insufficient defaulting to
  HOLD and ceiling gates mirroring upstream, parameters are namespaced per
  pack, unpinned providers and vacuous scopes fail closed, and evidence
  digests verify canonical-only by default with an explicit pre-migration
  legacy allowlist. Live CLI, project floors, provider loading and study
  adoption remain pending (#2824)

- Hardened the experimental, default-off gates discovery, CLI and floors
  against review findings: `--pack-dir` files are always `project:` packs
  (`aiwg:` stays reserved for the installed tree, never the cwd;
  `addon:`/`framework:`/`extension:` load only from manifest-declared
  bundles), manifest `gatePacks` dirs are contained by realpath with symlinks
  rejected and a 256 KiB pre-read cap, CLI evaluation requires a
  caller-asserted `--trusted-binding-digest` plus already-sealed holdout and
  upstream files (no auto-sealing), a missing upstream refuses instead of
  downgrading to HOLD, CLI reports carry `attestation: 'offline-cli'`,
  project floors are a required evaluator input loaded from `aiwg.config`
  (unreadable or invalid config refuses evaluation; reads only warn), the
  default floor is the shipped integrity-ceiling pack itself (suppressed only
  by a tightening all-scoped upstream-ceiling floor gate), ceilings gain a
  project-wide `'*'` default that per-study keys may only tighten, and the
  discovery fixture gains a second pack with same-type hard negatives and
  paraphrase queries. Provider loading, study adoption and any live,
  held-out, human-review or production evidence remain pending (#2830)

- Refreshed experimental, default-off D17 source dry-run pins after the gates
  phase 1 core moved the qualification statistics and canonicalised evidence
  digests; the corpus and split/gold pins are unchanged. Live evidence and
  approval remain pending (#2824)

- The Fortemi prebuilt-package gate (`npm run lint:fortemi-prebuilt-package`)
  ran `npm pack` with no timeout, so a wedged pack held the CI job until the
  runner timeout. The call is now bounded at 5 minutes, overridable with
  `AIWG_FORTEMI_PACK_TIMEOUT_MS` (a positive integer of milliseconds), and a
  timed-out pack fails the gate with an error naming the bound (#2802)

- Documented the text-only scope of experimental, default-off D24 input
  binding: numeric, boolean, and null values sit outside text-leaf binding and
  are never compared against lineage text, while their object keys remain
  text-bearing member positions that still need binding or
  `nonLineagePointers` coverage. No runtime behavior changes (#2784)

- Refreshed experimental, default-off D17 source dry-run pins after the shared
  acceptance threshold fix entered the source digest; the corpus and split/gold
  pins are unchanged. Live evidence and approval remain pending (#2611)

- Experimental, default-off D17 schema loading now resolves source and compiled
  layouts, so building the CLI no longer breaks the mandatory SQLite session
  regression suite. Refreshed uncollected source pins; live evidence remains
  pending (#2611)

- Experimental, default-off D17 held-out study now permits only the explicit
  uncalibrated-diagnostic calibration scope. Scoring consumes the approved mode,
  rejects calibrated approvals and forbids D09 qualification, calibrated gates
  or promotion claims; AC7/AC14 remain pending genuine D09 evidence (#2611)

- Experimental, default-off D17 synthetic study no longer leaks gold through
  ordinal record IDs, label parity, authority notes or payload lengths.
  Regenerated uncollected corpus, preregistration and approval-template pins;
  live evidence and operator approval remain pending (#2611)
- Experimental, default-off D29 collector integration tests use a small,
  deterministic offline corpus for seal, calibration and receipt checks.
  The full 2,000-row dry-run and production preregistration thresholds remain
  covered separately; live evidence and operator review remain pending (#2622)

- Experimental, default-off D29 collection now rejects public development demo
  seeds and corpus digests; paid-run instructions require a fresh private seed.
  Demo port wording explicitly states current use and excludes all other ports,
  with regenerated fixtures and pins; live qualification remains pending (#2622)

- Experimental, default-off D29 gold now uses an explicit single-port
  constraint for contradiction and an explicit lack of verified rollback
  coverage for the incomplete criterion. A possible-world regression covers
  every rendered template; the public `d29-study-v2` demo and manifest pins
  supersede the ambiguous v1 corpus before any live collection (#2622)

- Experimental, default-off D26 context-pruning reports hold bounded
  zero-variance reads at small n: a bounded quality metric whose per-pair
  differences are all identical (a zero-width bootstrap interval) is
  insufficient below the new preregistered `minimumZeroVarianceN`, even with
  passing economics and integrity, while an adequate identical sample remains
  eligible for PROMOTE. Ordinary decision behavior is unchanged (#2785)
- The D24 preprocessing gate and the recorded `RulesetResult` now share one
  immutable snapshot of the host-supplied lineage and verification, taken before
  the result is constructed. Caller-owned mutation during evaluation can no
  longer change the gate verdict or the recorded lineage; malformed lineage is
  still refused without dispatch. Experimental, default-off (#2783)
- Anchor experimental, default-off sensitivity probe subjects to canonical host
  artifact content (`apiVersion`, `kind`, `spec`) instead of caller-chosen
  artifact IDs: renaming an otherwise identical ruleset or binding shares the
  existing subject budget, while a genuinely new version mints a distinct
  subject only through a spec change. Ordinary decision behavior is unchanged (#2796)
- Redact unterminated private-key blocks with a bounded fallback (header plus
  up to 100 complete base64 body lines, so following prose is preserved) and
  recognize standalone `whsec_` and `glpat-` provider tokens, including inside
  base64-encoded blobs. Terminated blocks and all other token classes are
  unchanged (#2793)
- Experimental, default-off decision-assisted context pruning now preregisters
  a minimum protected-item count (`minimumProtectedN`, at least 2) in
  `ContextPruningPreregistration.v1`. Reports with fewer validated protected
  receipts HOLD with `insufficient-protected-sample` and
  `INSUFFICIENT EVIDENCE`, even at 100% retention; the shadow pilot is
  unchanged and live held-out quality/economics evidence remains pending (#2786)

- Bind experimental, default-off held-out collector baselines to the independent
  durable spend head. Changed or missing baselines fail before credential access
  even after run deletion; legacy heads require operator reconciliation (#2778)

- Experimental, default-off held-out collection pins each study's first approved
  budget beside its durable spend baseline, enforces cumulative USD/call/token
  thresholds in every mode after resumes or run deletion, and rejects structured
  PROMOTE claims from diagnostic and pre-fit calibration scorers. Live
  qualification remains pending (#2778)

- Close paid-output and deleted-history cap overruns in the experimental,
  default-off held-out collector: require attested free Jev output, reserve
  serialized input bytes plus preregistered provider overhead, retain monotonic
  spend outside run directories, and verify corpus generator/seed provenance.
  Live qualification remains pending (#2778)

- Experimental, default-off held-out collector rejects incomplete offline
  transports, reserves serialized input before dispatch,
  persists spend baselines across reruns, and reproduces synthetic rows from
  registered generators. Live qualification remains pending (#2611)

- Experimental, default-off TV-12 collection preregisters one charged retry for terminal
  provider failures, continues after exhausted measurement failures, and derives candidate
  margins only from at least 12 fully measured cases. Dry-run budgets include retries and
  prior-run reservations; ordinary decision behavior is unchanged (#2681).
- The decision graph declaration bundle includes its transitive protected-file
  types, so strict TypeScript consumers do not need `skipLibCheck` (#2740).
- Decision pattern packs require semantic subjects before inference, including
  classification text, RAG passages and comparison text, citation claims and
  source text, candidate evidence, and proposed tool calls. Synthetic fixtures
  and projection checks keep content separate from code-owned authority (#2743).
- Native decision batches without durable receipts now record shared usage once
  in `RulesetResult.spec.batchRequests`. Answers reference their request and carry
  null usage, preventing duplicated token totals in exports and reports (#2745).
- Reject the root pointer in decision `nonLineagePointers` as malformed host
  verification (`unverified` review, nothing dispatched) instead of treating it
  as covering every text-bearing input position. Scoped subtree declarations are
  unchanged (#2795).
- Caller cancellation during experimental, default-off routing dispatch now
  records the `cancelled` terminal reason while keeping unknown-cost accounting
  (null spend and usage) in the receipt; non-cancellation unknown-cost failures
  still record `cost-unknown` (#2792).
- The routing control drill reports an active-run-pin mismatch through
  `RoutingControlDrillError` with the before and after pins beside the current
  circuit, policy and rollback state, instead of a stateless contract error.
  Successful drill behavior is unchanged (#2791).
- The experimental, default-off D26 context-pruning evaluation report rejects a
  `holdoutAccessedAt` attested after the evaluation clock beyond a five-minute
  skew allowance (`CONTEXT_PRUNING_HOLDOUT_CLOCK_SKEW_MS`, injectable via
  `evaluationNow` for deterministic tests), so a future timestamp can no longer
  satisfy the preregistration ordering check. Ordinary decision behavior is
  unchanged (#2787).
- The experimental, default-off routing control drill re-reads policy history
  when a policy restore throws, so a throw-after-install reports the installed
  policy as inconsistent instead of the stale pre-restore state (#2790).
- The experimental, default-off egress live qualification runner now requires
  the `AIWG_DECISION_EGRESS_LIVE=1` opt-in inside `runEgressLiveQualification`
  before credential or transport use; in-process live calls without it are
  refused, while the synthetic offline-transport path needs no opt-in (#2801).
- Pin experimental, default-off D25 issue-triage held-out scoring to preregistered
  calibration evidence: the evaluation manifest now freezes the calibration registry
  and compatibility policy digests plus a per-sample request rule (requested alias,
  sample-bound runId, calibration artifact, not-before instant), and the report
  builder rejects swapped registry, policy or request inputs before scoring.
  Manifests without a pin still score without a registry; live Jev evidence and
  held-out labels remain pending (#2794).
- The experimental, default-off routing pilot now carries the remaining-cost cap
  into every reservation and dispatch, so a fallback admitted under its estimate
  cannot authorize spend above the remaining run budget; attempts without known
  charged spend stop before dispatch instead of counting unknown cost as zero.
  Post-dispatch overrun detection is retained as a safety check (#2789).
- Stop the experimental, default-off D12 live qualification on a per-call
  usage-bound breach: a call reporting more than its approved 4000-token bound
  is charged in full and records a budget breach that refuses every later
  reservation. Usage exactly at the bound still settles normally. The Jev
  transport offers no provider-side output cap, so the reservation, the breach
  refusal and the run stop are the per-call enforcement; ordinary decision
  behavior is unchanged (#2800).

- Experimental, default-off gates capability phase 1 core: closed versioned
  GatePack/GateBinding/GateReport schemas with catalog entries, a namespaced
  registry with monotone-tightening `extends` proofs, a pure deterministic
  offline evaluator with digest-bound never-upgrade reports, four pinned core
  metric providers, an exact Clopper-Pearson interval, and canonical-JSON
  qualification evidence digests with a versioned legacy mode. There is no
  CLI, no project floor enforcement, no addon provider loading and no
  migrated study; live criteria remain pending (#2824)
- The experimental, default-off D26 context pruning report records
  `insufficient-quality-evidence:<metric>` for every remaining insufficient
  quality decision at or above the overall minimum n, so it yields HOLD with
  `INSUFFICIENT EVIDENCE` instead of omitting the decision from the findings (#2788).

- Context-planned decision invocations preflight the worst-case completion result
  envelope before dispatch: every evaluation is assumed to carry every usage
  entry with the binding's full retry attempts and answer-domain distributions,
  so a many-alias invocation whose per-evaluation plan clones cannot satisfy
  entry admission now rejects with `invalid-input` before receipts, credentials
  or transport instead of discarding completed provider work after dispatch.
  Enforce invocations with 13–21 aliases now reject pre-dispatch (fail-closed).
  The TV-12 enforce canary covers the 24-question `many-short` shape as
  rejected-before-dispatch; fitting invocations are unchanged (#2797).

## [2026.9.24] - 2026-09-27 - "Deterministic dispatch cap test"

### Fixed

- The parallelism-cap assertion saturated dispatch slots with 250ms tasks
  while the 5th dispatch's own admission work can outlast them on loaded
  runners, freeing a slot so it resolved instead of rejecting. Saturating
  tasks now hold for 8s so the cap check runs against genuinely saturated
  slots. This unblocks npmjs publication, which gates on the full suite.
- Discovery framework cache: `aiwg discover`/`show` retain framework
  warnings, expose stale framework diagnostics with scoped repair, and
  refresh rebuilt Fortemi caches (#272).

## [2026.9.23] - 2026-09-27 - "CPU bound gates isolated measurement"

### Fixed

- The D05 load-harness CPU comparison gated the process-wide wall-clock
  fallback — which includes the runner and sibling workers — against the
  fixed manifest bound, failing conforming code on shared runners. The
  publish container runs Node 20, which lacks `process.threadCpuUsage`, so
  every publish run measured the fallback (observed 100 vs limit 80). The
  manifest CPU bound now gates only isolated thread-CPU results; the
  observed value stays recorded in resources for informational use.

## [2026.9.22] - 2026-09-27 - "Doctor names installation drift"

### Fixed

- Under installation identity drift, `aiwg doctor` resolves providers from
  the stale canonical install, so a provider that shipped after the install
  (muse) was reported as a bare `Unknown provider: muse` — reading as a
  registry defect when it is really a stale-install condition. When
  `AIWG_INSTALLATION_DRIFT` is present, the check now names the stale
  canonical install and points to `aiwg installation adopt` (#270).

## [2026.9.21] - 2026-09-27 - "Decision runtime, effect ledger, and Muse Code provider"

The Jev decision platform entries below cover the work merged after
v2026.9.20. The decision runtime ships disabled by default and stays
experimental where noted. Several entries close offline gaps only; the live
qualification each one still needs is tracked in the follow-up issues named
in the entry.

### Changed

- **Breaking (decision runtime):** state projection is now mandatory for
  network egress. `evaluateDecisionRuleset` denies dispatch to any adapter that
  does not declare `capabilities().egress = { mode: 'none' }` when no
  `projection` policy is supplied, returning `data-boundary-denied` before
  credential resolution or transport on single, native-batch and fallback
  paths. Integrations that evaluated Jev or other network adapters without a
  projection policy must add one, or (local and test harnesses only) pass the
  host-only opt-out `projection: { mode: 'unprojected-local' }`, which is
  recorded as `spec.projection` in the v1alpha2 result and receipt. Projection
  origin and region are now bound to the adapter's declared destination
  (`JevDecisionAdapter` gains a `region` option; an undeclared or `unknown`
  region is denied), `restricted` fields need an explicit `maxSensitivity`
  ceiling, and incomplete projected context downgrades results to `review`. The
  Jev request `state` and the subagent prompt input now carry the trust
  partition as `{ verified, untrusted }`. The `decision-evaluate` dispatcher
  accepts `projectionPolicyPath` and `adapterOptions.jev`, and refuses
  network-capable adapters without a policy (#2678, #2597).
- Decision results that carry native-batch provenance (`attempts[].batch`,
  `batchResult`), admission, context, or provider-prefix evidence are now
  written as `decision.aiwg.io/v1alpha2`, including when the ruleset, binding,
  and definitions are v1alpha1. The v1alpha1 `DecisionResult` and
  `RulesetResult` schemas match the 2026.9.20 release again and reject these
  fields. Every evaluator result and invocation receipt payload passes the
  `assertDecisionResultWriterVersion` gate. Consumers that enable `batching`,
  `batchReceipts`, `scheduler`, `providerPrefix`, or `context` must accept
  v1alpha2 results. Released v1alpha1 results still validate unchanged. This
  resolves the D07 writer-version follow-up (#2671).
- The semantic result cache's `spec.cache` caller receipt is now defined in
  the v1alpha2 `RulesetResult` schema and treated as a v1alpha2-only field, so
  a cache-enabled evaluation always writes a v1alpha2 result. Cache events feed
  the D14 metric pipeline through `resultCacheMetricsSink`, including `bypass`
  and `single-flight`. `FileResultCacheStore` can be bound to the shared D10
  lifecycle policy for retention, export, and cascading source-receipt
  deletion. The result-cache doc adds a key construction security review
  (#2609). Remaining limits: there is no encrypted store for confidential or
  restricted classes, no distributed lease or fencing, no shadow
  qualification, and storage file names are still unkeyed hashes (#2687).
- D06 context planning now fails closed by default: `context` combined with
  native batching and no `context.rollout` returns `context-unqualified`
  before capability, credential or transport access instead of running
  partitioned native batches unqualified. Set `rollout: { mode: 'observe-only' }`
  or a qualified `enforce` mode, or disable batching. A stale context plan now
  fails as `context-plan-stale` (previously `invalid-input`), and every context
  rejection carries a body-free `spec.contextFailure` diagnostic with the
  planned and current plan digests for stale plans.
  `DecisionContextEvidence.v1` now requires estimator, profile, limit, margin
  and estimation-error fields and closes every object. Incomplete context
  downgrades to `review` / `insufficient-information` with no outcome, which
  the v1alpha2 RulesetResult schema accepts (#2678).
  `assertContextQualified` throws `rollout-unqualified` (#2599).
- D05 admission rejections are recorded as `dispatchCertainty: 'not-sent'`
  with the typed reason and admission evidence, so durable receipts end
  `completed` instead of `execution-uncertain` for work that was never
  dispatched. A dispatched attempt with an unknown outcome still ends
  `execution-uncertain`. Admission controllers are now keyed by trusted
  `workspace.id` through `DecisionAdmissionRegistry` rather than by scheduler
  policy object identity; reusing a profile revision with different limits
  fails closed as `invalid-definition`, and an unconfigured provider is
  rejected as `unconfigured-provider`. Retry backoff releases the evaluator
  scheduler permit in receipt-free runs, and a queued target timeout reports
  `timeout` rather than `cancelled` (#2670).

### Added

- Experimental Muse Code provider (`--provider muse`, no aliases), per
  `docs/architecture/adr-muse-provider-target.md`. It adds registry and
  capability-matrix entries, model catalog rows marked unverified, and a
  skill writer. Skills deploy to project `.agents/skills`, and to
  `$XDG_CONFIG_HOME/muse/skills` only with `--scope user`. Other additions:
  - a discover-first `AGENTS.md` bridge that needs workspace trust;
  - one managed `SessionStart` hook in `.muse/hooks.json`, preserving
    operator hooks and with a `--no-hooks` opt-out;
  - an opt-in `--mcp` settings profile;
  - export-first session import;
  - an optional `muse exec` Ralph adapter;
  - an opt-in, evidence-gated live smoke (`npm run smoke:muse:live`).

  Delivered from GitHub PRs #257–#269 (jmagly/aiwg#225–#238). Verified
  against an installed Muse Code 1.4.0 on 2026-09-25:
  - Muse loads the deployed skills, the `AGENTS.md` bridge (trusted
    workspaces only), the managed hook, and the `--mcp` server
    (`mcp__aiwg__*` tools).
  - `muse exec` behaves as the Ralph adapter expects: the `--json`
    envelope, exit codes, `--session-id` create-or-continue, and `--`.
  - Session logs live in `$XDG_DATA_HOME/muse/sessions`.
  - `muse-spark-1.3` is observed in real runs.

- Effect ledger foundation (experimental, library only). The v1 contract,
  ADR, `schemas/effects/*` and golden fixtures pin effect IDs (`eff1_…`, plus
  the `d13.review/v1` adapter derivation equal to D13's `reviewDigest`), DSSE
  in-toto records, the keyring, checkpoints and exit codes (#2715). Shared
  primitives move to `src/storage/protected-files.ts` and
  `src/security/signing.ts`, and the credential store takes a configurable
  service and account (#2716). The new `src/effects` library, exported from the
  package API, records intents and outcomes in per-writer hash-chained
  segments signed by a dedicated Ed25519 ledger key from the host secret
  service, with first-writer-wins index files, payload-digest conflicts,
  signed key rotation, signed checkpoints published to a git ref, D10
  tombstones and `verifyLedger`. Storage resolves through the artifact store
  and fails closed when an external root is unavailable (#2717, #2714).
- Effect ledger verifiers, CLI and adoption (experimental).
  - Verifiers: a tri-state (`present`, `absent`, `unknown`) verifier framework
    with the built-in `git.commit`, `git.tag`, `file.digest` and
    `decision.receipt` verifiers (#2718), and `tracker.comment`,
    `tracker.issue.closed` and `tracker.pr.merged` for Gitea and GitHub. The
    tracker verifiers resolve the tracker from the project config and git
    remotes, never contact mirrors, follow the tracker access order and answer
    `absent` only after a complete, authenticated read (#2719).
  - CLI: `aiwg effect` with `id`, `intent`, `record`, `lookup`, `reconcile`,
    `verify`, `checkpoint`, `kinds`, `keys` and `recover-lock`, JSON output and
    the contract exit codes (0 present or recorded, 3 absent, 4 unknown, 5
    conflict, 6 integrity failure, 7 artifact root unavailable). `record`
    writes the signed intent, runs the verifier and appends `completed` in one
    call. `kinds` lists the git, file, decision, review-continuation and tracker
    kinds. The ledger key stays in the host secret service, and only key IDs
    and public keys are printed. `recover-lock --authorize` removes a stale
    ledger lock left by a dead writer and records the recovery. Scope and key
    custody come from the `effects` block of `aiwg.config`. The aiwg-utils
    `effect-ledger` skill and quickref phrases route agents to it (#2720).
  - D13 review adoption: `LedgerReviewEffectJournal` records a signed intent
    before a review continuation and `completed` only on a `present`
    verification, and the `decision.review.continuation` verifier reads the
    review store. Legacy HMAC receipts import as `completed` records (#2721,
    answers #2677).
  - D16, skills and #1567: an opt-in resolver out of `execution-unknown`.
    The job worker can record a `decision.receipt` effect before it writes
    the job record, and `reconcile(..., { resolveUnknown })` promotes an item
    only on a `digest-match` verification through one gated contract
    transition (`attempts[].resolution`); `state-match`, `absent` and
    `unknown` never resolve, nothing is re-dispatched, and the default
    reconciliation is unchanged. `aiwg effect probe` runs a verifier without
    writing records (for "did this PR merge"). address-issues records its
    cycle comment with the `aiwg-effect` marker and confirms merges with
    `reconcile` or `probe`; issue-close guards its closing comment with
    `lookup` and records the comment and the closure. Effect records link the
    authorizing operator decision (`reviewApprovalLinks`), and
    `aiwg effect verify --with-decisions` checks the decision chain and every
    linked event (#2722, #1567).
- D05 admission control offline gaps: reserved per-principal concurrency and
  `maxPrincipalShare` caps on shared workspace and provider pools, token-bucket
  fairness for large requests, breaker transitions recorded in admission
  evidence and a bounded history, a profile-change audit trail, the admission
  storm runbook with an executable drill, and load manifest v2 with an offline
  fake-time harness and digest-bound result records. Live burst, spike and
  soak runs, shadow and canary rollback, and a qualified load manifest are
  tracked in #2682 (#2601).
- D10 offline evidence: secret-material rejection for decision receipts, batch
  receipts and result-cache entries; projection-policy and
  `decision-lifecycle/v1` JSON schemas; subject-level lifecycle backup/restore
  and cross-surface tombstone resolution; telemetry retention derived from the
  common lifecycle policy; a real-evaluation stdout/stderr and activity-record
  privacy capture harness; a projection policy matrix; and the D10
  threat-control mapping (#2597).
- D14 live decision telemetry: the evaluator records spans while it runs
  instead of rebuilding them from the finished result, and W3C trace context
  crosses the adapter and transport, durable invocation receipt (which records
  an immutable `traceparent` and links replays), durable batch receipt, async
  job and review boundaries. Review and action spans join the #1567 operator
  audit chain. Live telemetry also records the D05 `decision.admit` span as
  the admission happens (lease-scoped, with breaker transitions inside the
  span) and a metadata-only D10 `decision.project` span for each applied
  projection step or denial (#2601, #2678). All 11 required golden scenarios
  run against the real runtimes, plus sanitized incident export and orphaned
  link goldens. Live collector qualification and the telemetry-loss, egress,
  credential and incident drills are tracked in #2685 (#2605).
- Four-platform Grok Build qualification contract, live smoke receipt, upstream
  drift check, and stable-promotion gate. The adapter remains experimental
  until released-binary evidence is complete; Grok Build remains distinct
  from Grok Bot and Grok web Build.
- D04 native shared-state batching for compatible Jev evaluations. Independent
  questions that share the same decision subject, projected state, stage,
  adapter, target, egress policy, host policy and deadline can be sent as one
  native provider request, with stable opaque question IDs; any missing,
  extra, duplicate or wrong-primitive answer invalidates every sibling in that
  request. Native batching is side-effect-free and disabled unless the caller
  supplies an enabled `batching` policy. An evaluator-level native-versus-single
  benchmark provides digest-verified TV01, TV08 and TV22 evidence (#2598).
- D07 batch receipts and shared accounting: the `decision-batch-receipt/v1`
  record owns each shared provider request's identity, append-only attempt
  chronology, usage and cost, and evaluation results link to it rather than
  copying shared totals. Usage is counted once per attempt, unknown cost stays
  `unknown` (or `bounded-unknown` under a reviewed bound), a configured
  `batchReceipts.maxCostMicros` fails closed before dispatch, and per-answer
  allocations are reporting-only. Durable replay persists governed result
  values, reconciles retries and split partitions, and rejects insecure
  persistence directories. The two closure follow-ups are resolved in this
  release: the writer-version gate (#2671, under Changed) and store integrity,
  encryption and lifecycle (#2672, below) (#2602).
- Durable decision batch receipt and result stores now seal every receipt
  revision and result snapshot with a required HMAC-SHA256 integrity key,
  encrypt result values at rest with AES-256-GCM bound to tenant, project,
  batch, question, answer and revision, and bind both stores to the
  `decision-lifecycle/v1` receipt rule: retention expiry, D10 erasure with
  body-free tombstones and result cascade, hold-aware sweeps, and restore that
  refuses erased or expired content. `FileBatchReceiptStore` and
  `FileBatchResultStore` constructors now require these options, and unkeyed
  stores are refused until an explicit, authorized `migrateLegacy`. Replay of
  an erased or expired durable batch never re-dispatches and reports the new
  v1alpha2-only reason `batch-record-unavailable`; tampered or unmigrated state
  reports `persistence-error` (#2672). The in-memory batch stores remain
  unkeyed test fixtures, legal holds rely on the host hold authority, and
  migration is a host API rather than a CLI command.
- D08 primitive-aware acceptance policies keep provider values,
  distributions, native confidence, derived statistics and calibrated risk
  separate, compare in exact basis points, and route explicitly; quantized
  probabilities and ties require declared review behavior. Shadow replay
  against stored observations and promotion records are use-case scoped and
  marked `actionAuthorization: not-authorized`. An acceptance result is
  evidence, not action authorization (#2596).
- D09 calibration registry and model-version compatibility: immutable
  calibration artifacts keyed by the full evidence-producing identity, and
  compatibility relations as the only way to reuse an artifact for another
  identity. With a `calibrationCompatibility` binding, the evaluator pins a
  compatibility decision per invocation and alias after the adapter reports
  its actual model; a non-allow decision removes only the derived calibrated
  risk, and the decision is recorded in `spec.calibrationCompatibility`.
  Calibration is a population estimate, not a correctness guarantee (#2600).
- D17 ensemble, champion/challenger and drift-response contracts:
  experimental `DecisionEnsemblePolicy.v1`, `DecisionChampionChallenger.v1`,
  `DecisionDriftResponse.v1`, `DecisionEnsembleAggregate.v1` and
  `DecisionEnsembleIntegrityReport.v1` schemas, pure validators, a
  deterministic reference aggregation library, and fixtures. Aggregates are
  labelled a stability signal, not correctness, and integrity reports can only
  keep or tighten `PROMOTE`/`HOLD`/`ROLLBACK`. There is no runtime
  orchestration yet; execution, shadow routing and drift response remain on
  #2611 (#2679).
- D18 runnable Jev pattern packs and an offline-first playground, shipped in
  the `aiwg/decision` API and the `decision-engine` addon's
  `decision-playground` skill. Each fixture now runs through the production
  `evaluateDecisionRuleset` with the pack's governed definitions, ruleset and
  offline binding over a recorded-replay Jev transport, and live caps are
  enforced before dispatch through scheduler admission (resolving #2673). The
  `dependent-two-stage` pack stays `unavailable` until the D12 graph runtime
  qualifies, live probes dispatch questions individually, provider-reported
  overruns after a call route to review rather than being prevented, and
  durable review remains experimental for production use (#2607).
- D12 dependent decision DAGs: `decision-evaluate` skill resolution through
  the capability catalog and a Flow invoker that passes only projected
  evidence, approval stages behind Flow `gate` nodes, explicit `abstained` and
  `unsupported` outcomes, seeded graph property tests, a paired offline
  benchmark and unique DAG IDs. The runtime stays experimental; live benchmark
  and G5/G6 qualification are tracked in #2686 (#2608).
- D30 compile and prefix cache offline gaps: Jev and LLM-subagent adapter
  compile, five cache schemas, pinned provider-prefix compatibility records,
  metadata-only cache telemetry, an identity mutation and property suite,
  evaluator parity tests, and CCP qualification evidence retained at an exact
  commit. The measured G5 benchmark misses its target, so the compile cache
  stays host opt-in and disabled for Jev; provider prefix-cache reporting and
  live economics are tracked in #2683 (#2603).
- D16 asynchronous jobs: killed-child crash fixtures at the submit, queue,
  cancel and finalization write boundaries prove restart reconciliation
  without replaying an executor. Live and deployment qualification is tracked
  in #2688 (#2610).
- D11 conformance harness: TV01–TV25 vendor vector definitions checked in with
  recorded synthetic inputs, and all 25 execute offline; `CON-*`, expanded
  `CNC-*`, real `DRF-*` drift and adversarial injection suites; M05, M07, M10
  and M11 amendment suites linked into the G2/G4 gates; fixture provenance for
  every decision fixture, example and retained evidence file with a
  completeness test; a full-lifetime privacy capture over the aggregate run;
  and gate flags derived from recorded evidence rather than caller-supplied
  booleans, with every TV executor mapped (#2675). M05 now also asserts that
  the review existence oracles stay closed, the aggregate release record is
  retained at an exact commit under `docs/decision/evidence/` with a
  fixture-provenance entry, and the two tests that wait on real child
  processes are documented as legitimately process-based. DMN/OPA import
  (M07, #2612) and live research egress (M08) are out of scope. Held-out
  datasets, live Jev conformance and reviewer decisions are tracked in #2684
  (#2604).
- D13 durable human review and idempotent resume:
  `runOfflineReviewAuthorizationFixture` runs eleven unauthorized attempts
  against the real file store under a non-permissive
  `PinnedReviewAuthorization` and proves zero unauthorized effects. The
  packaging CI lane runs it with the durable and matrix fixtures from the packed
  tarball, and so does the offline pattern smoke. `openSensitiveView` is an
  access-audited, retention-bounded sensitive view: it is disabled unless the
  pinned policy lists `sensitiveViewRoles`, it appends a
  `sensitive-view-accessed` event before it reads host-held material, and it
  never persists that material. An optional D10 lifecycle binding caps review
  retention by the shared `review` rule, hides reviews past retention, applies
  the rule's export setting, and lets `eraseDecisionSubject` tombstone or purge
  reviews through opaque references, so an erased approval never executes.
  Cross-process tests race claim and resume across four processes and SIGKILL
  children at store publication seams and inside the executor. The docs state
  that human approval is not model correctness, and that downstream
  authorization and outcome verification stay mandatory. The review runtime
  remains experimental. Production executor-side completion receipts stay
  behind the pluggable `reconcile` and ledger interfaces. The production
  authority, importer, executor ledger and live crash matrix are tracked in
  #2677 (#2606).
- The `decision-engine` addon is installable and usable from the npm package:
  install is documented, bulk deploys (`aiwg use all`, framework deploys) no
  longer include it, the examples ship in the addon, and the deployed
  dispatcher finds its runtime from a deployed skill copy, covered by a
  clean-install test (#2641).

### Fixed

- Muse Code integration fixes found by live testing against Muse Code 1.4.0:
  - The managed `SessionStart` hook failed inside Muse. Muse rejects the JSON
    report `aiwg refresh --quiet` prints as hook output, and provider
    detection resolved `claude`. The hook now runs
    `aiwg refresh --dry-run --quiet --provider muse > /dev/null`, and existing
    managed hooks are upgraded in place.
  - `aiwg sessions import` rejected real 1.4.0 exports. It now accepts
    epoch-microsecond timestamps and null causation ids, skips retained
    transaction frames, and has a fixture scrubbed from a real export.
  - Ralph `muse exec` adapter:
    - `parseOutput()` reads the verified `run.terminal.*` record for the answer
      text and settlement.
    - The prompt follows `--`, so a leading `-` no longer exits 2.
    - AIWG's session id is passed as `--session-id` again, which pins or
      continues the Muse session.
  - The model catalog marks `muse-spark-1.3` active and observed.
  - `npm run smoke:muse:live` now checks that Muse loads every deployed skill.
- The packaged `decision-evaluate` dispatcher crashed with a `TypeError` for
  any request with `receiptDirectory`, because it built the receipt store
  without an integrity key. It now takes the key from host configuration
  (`receiptIntegrityKeyRef`, optional `receiptIntegrityKeyEncoding`) and fails
  closed with `receipt-integrity-key-missing` or `receipt-integrity-key-invalid`
  before evaluation. The key's logical reference cannot be used as a backend
  credential (#2639).
- Decision schema validation compiled every caller schema on every call. Compiled
  validators are now cached by canonical digest in bounded LRU caches, cutting
  a warm ruleset evaluation from about 100 ms to about 2.4 ms and removing the
  receipt barrier race test timeout under CPU contention (#2660).
- Cross-scope existence oracles in the D30 compile cache and the D13 review
  store are closed. Missing, out-of-scope and unauthorized reviews raise the
  same `ReviewAccessError('Review not found')`, and each tenant and project
  keeps reviews in its own keyed directory, so review IDs are unique per scope
  and flat-layout revision files are not migrated. The compile cache is bound
  to `decision-lifecycle/v1` with body-free tombstones and no restore after
  delete (#2674).

## [2026.9.20] - 2026-09-21 - "Stable channels and exact-source evidence"

### Changed

- Stable releases use `latest` as the only stable dist-tag for `aiwg`,
  `@aiwg/cli`, and `@aiwg/cockpit`. The legacy `next` alias is retired from
  npmjs.org and the Gitea package mirror, with release verification requiring
  it to be absent.

### Fixed

- Post-publish Socket evidence is bound to the exact signed release source:
  tag publication passes the release version and source commit directly to the
  fail-closed audit workflow instead of relying on the public mirror's default
  branch history (#2635).

## [2026.9.19] - 2026-09-21 - "Decision backends and provider handoffs"

### Added

- Normalized `decision.aiwg.io/v1alpha1` definitions, rulesets, bindings,
  decision results, and ruleset results with schema/semantic validation,
  immutable pins, deterministic composition, bounded retry/fallback, and
  replay-safe receipts (#2573).
- Interchangeable Jev and ordinary LLM-subagent decision adapters behind one
  AIWG-owned contract, plus backend-swap examples, fixture-only conformance
  tests, the opt-in `decision-engine` addon, and a separately gated live Jev
  smoke command.
- `aiwg bot-handoff` creates reviewable, provider-neutral drafts for routines,
  teammate profiles, connector recommendations, and memory references.
- `aiwg build-verify` checks deployment and discovery before provider-driven
  build or CI work; Grok Build additionally requires native inspection.
- Optional Grok Bot native adapter scaffolding for routines, teammates,
  connector install profiles, registered machine health, and memory references.

### Changed

- Stable publication aligns and verifies both `latest` and `next` dist-tags
  for all three packages on npmjs.org and the Gitea package mirror.

### Fixed

- Tag-bound npm publication invokes the fail-closed Socket audit directly as a
  reusable workflow instead of depending on the public mirror's divergent
  default branch. The v2026.9.19 run exposed an annotated-tag versus peeled-
  commit binding defect corrected in v2026.9.20 (#2635).

### Documentation

- Decision architecture, evaluation semantics, confidence provenance,
  migration/rollback guidance, runtime credential boundaries, and FlowGraph
  integration guidance.
- Provider-neutral bot handoff and build verification guides, plus Grok Build
  CI setup and Grok Bot product guidance.

### Omitted from the 2026.9.19 notes

These decision changes shipped in v2026.9.19 but were folded into the
baseline entry above when the release was published. They are recorded here
after the fact; the release and its date are unchanged.

- The Jev transport follows the official SDK request, retry and cancellation
  semantics: normalized request IDs, retry hints, HTTP status classification
  and credential failures, with bounded response and origin handling and
  preserved transport provenance. Custom Jev origins fail closed unless
  approved, approved origins are pinned to vetted DNS addresses over isolated
  sockets, and JSON parsing is bounded (#2593).
- Structured `decision.aiwg.io/v1alpha2` instruction and criteria entries:
  bounded portable JSON values are admitted and validated before
  canonicalization and mapped to the Jev and LLM-subagent adapters, with
  v1alpha2 schemas for every decision artifact kind, dual v1alpha1/v1alpha2
  readers, explicit conversion, and OPS-008 writer and rollback gates. Unsafe
  YAML, empty instructions and proxy or accessor arrays are rejected (#2594).
- Invocation receipts are acquired and persisted atomically before remote
  execution, as immutable HMAC-protected revisions published without locks.
  Ambiguous receipt retries are rejected, live locks are guarded, and replay
  and crash integrity are covered by tests (#2595).

## [2026.9.18] - 2026-09-21 - "Dataset conformance binds prior stable evidence"

### Added

- The Dataset Intelligence matrix executes adversarial, replay, checkpoint,
  provenance, privacy, offline, standards, and parity corpus cases instead of
  accepting fixture presence as evidence.
- A digest-bound copy of the v2026.9.17 dataset contract now drives an
  executable prior-stable migration cell covering schema validation,
  capability negotiation, plan and receipt integrity, and checkpoint upgrade.

### Changed

- Dataset Intelligence documentation reports the mode-specific matrix totals:
  13 local passes with two controlled cells pending, and 14 cross-repository
  passes with the live-server cell still pending.
- The million-record discovery-reader memory assertion runs in an isolated
  garbage-collected process and measures retained memory rather than transient
  full-suite allocation pressure.

### Fixed

- JSONL discovery rejects records that exceed the configured nesting limit,
  including adversarially deep arrays and objects.

## [2026.9.17] - 2026-09-20 - "Dataset contracts ship with the runtime"

### Added

- The supported `aiwg/dataset` package entry exposes the dataset runtime to
  clean-installed consumers instead of requiring source-tree imports.
- Fortemi dataset capability manifests, schemas, negotiation vectors, and wire
  vectors are included in the published package.

### Changed

- Dataset conformance CI installs and exercises the packed package, validates
  all 20 version and 11 wire vectors, and pins cross-repository qualification
  to the final signed Fortemi React Lane B source.
- The public provider inventory, Agent Skills matrix, and context bridge
  expectations include the experimental Grok Build provider added immediately
  before this release.

### Fixed

- The clean-install dataset packaging gate seeds the exact lockfile-bound
  `@fortemi/core` archive from the offline npm cache instead of requiring an
  unavailable registry packument.
- Provider indexed-access tests distinguish an explicitly unsupported surface
  from a missing indexed artifact.

## [2026.9.16] - 2026-09-17 – "Grok Bot goes stable"

### Added

- Native **grokbot** provider (stable): Agent Skills deploy with a fail-closed
  skills root, wizard/schema allowlists, model policy, manual-export session
  import, quickstart docs, and a cloud-session global-install path so Grok Bot
  loads AIWG like other harnesses (#196, #210, #211, #209 evidence track).
- `aiwg sessions export build --include-bytes` embeds locally available
  session-event attachments and registered-output files as native Fortemi
  BLAKE3 blob sidecars; `export unpack` verifies and recovers their exact bytes.

### Fixed

- Session export refuses to overwrite an existing shard or receipt unless
  `--force` is explicit, binds catalog tags and full session metadata into the
  reviewed plan, and rejects post-plan registered-output or attachment drift.
- Hermes JSONL session exports are accepted by the current importer shape.
- Grok Bot clean-install steward gaps: registry-path warning, `providers[]`
  update on `aiwg use --provider`, doctor parallelism sync, and
  `.aiwg/backups/` gitignore (#246–#249).
- Cockpit verifies browser-bound desktop delegation over mTLS (issuer binding).

### Documentation

- Grok Bot provider docs, evidence catalog for optional natives (#209), and
  cloud-session global AIWG install runbook notes.

## [2026.9.15] - 2026-09-15 – "Give the slow path room to finish"

### Fixed

- The npm-publish provider-integration test's full `bin/aiwg.mjs use sdlc
  --provider codex` invocation now allows 150s (test timeout 180s) instead of
  60s. That call is the only one in the file that goes through the router's
  cold `tsx` compile path rather than invoking `deploy-agents.mjs` directly;
  under CPU contention from adjacent heavy integration suites on the
  npm-publish GitHub Actions runner, 60s was measured too tight and produced a
  deterministic `spawnSync ETIMEDOUT`, blocking npm publication of 2026.9.14
  three times in a row with no code-level regression (the identical commit's
  full suite passed cleanly on the project's own CI). This release carries no
  functional changes beyond that timeout and the version bump; see 2026.9.14
  below for the actual release contents.

## [2026.9.14] - 2026-09-15 – "Session evidence leaves the repository"

### Added

- `aiwg sessions export plan/build/verify/unpack` packages selected catalog
  sessions into portable, lossless `full-v1`/`2.0.0` Fortemi Knowledge Shards
  using `@fortemi/core`'s real conversion APIs, with a reviewable plan bound
  to exact session/event digests that rejects stale or cross-workspace
  selections before writing.
- Claude web/account exports (`conversations.json`) import through a new
  `manual-export` acquisition mode on the Claude adapter, matching the
  existing Copilot/Cursor pattern -- distinct from the local JSONL/hook
  session source, with explicit format detection and duplicate-id rejection.
- Registered analysis outputs (#2003) are discovered and matched to selected
  sessions by explicit source reference and carried through the export
  pipeline as `aiwg.session-output` shard records, never inferred from a
  filename.
- A synthetic export-manifest record preserves the shard's index-level
  `source.repo`/`privacy` metadata through the same native `tags`/
  `provenance_events` mechanism every other record uses, closing the one gap
  a full-v1 archive otherwise has no native place to carry.

### Fixed

- `test-conformance inventory` no longer flags a `.py` test file as a
  runner mismatch just for importing `unittest.mock`; the classifier now
  requires actual unittest-runner usage (`unittest.TestCase`, `unittest.main()`,
  a real `import unittest`) (#202).
- `test-conformance collect --mode controls` accepts a `--control <id>`
  selector so negative controls can be collected one at a time, keeping any
  single receipt from growing with every control declared on a lane and
  avoiding the 16 MiB evidence-document ceiling (#201).

### Documentation

- `docs/sessions/cli.md` — worked guide for the full
  import → select → export → verify → recover workflow, with a support
  matrix listing only combinations backed by an actual test run.
- `docs/providers/claude-code-sessions.md` — acquisition prerequisites and
  known limitations for the Claude web/account export adapter.
- `agentic/code/addons/testing-quality/docs/conformance-workflow.md` —
  documents the controls-receipt size ceiling and the `--control` selector
  workaround.

## [2026.9.12] - 2026-09-15 – "Release workflows get their own lanes"

### Fixed

- Gitea release, plugin packaging, npm, and site-notification workflows now
  use distinct concurrency groups. A tag push previously placed unrelated
  workflows in the same literal `release` group, causing Gitea to cancel
  release creation and plugin packaging while another release workflow ran.
- npm provenance verification now waits up to fifteen minutes for the large
  root package to leave npm's processing state. The publication job timeout
  increased to forty-five minutes so artifact signing, SBOM generation,
  checksums, and release upload still have time after the bounded wait.

## [2026.9.11] - 2026-09-14 – "A release waits until the evidence arrives"

### Fixed

- GitHub release publication now retries npm provenance lookups for up to three
  minutes after an accepted publish. Large packages can remain in npm's
  processing state after smaller workspace packages are visible; the old
  single lookup after ten seconds failed the job and skipped cosign signatures,
  the SBOM, checksums, installer, and GitHub release assets. Lookup failures are
  now retained through the retry loop so the final diagnostic explains which
  package or attestation remained unavailable.
- The OMP native conformance workflow now pins checkout, Bun setup, and artifact
  upload actions to immutable commits, closing the remaining floating action
  references found by the release-cut CI supply-chain audit.
- Cockpit's in-process Bridge integration now supplies a deterministic artifact
  index command seam. The test no longer inherits whichever global `aiwg`
  installation happens to be on the runner, which previously produced a 502
  when that installation was absent or identity-gated.
- The steward delivery helper's signal-cleanup regression test now allows the
  terminated shell's filesystem cleanup to become observable before asserting
  that its temporary directory is gone, removing a runner-dependent race at
  process close.

## [2026.9.10] - 2026-09-14 – "Nothing that looks clean is quietly empty"

### Added

- Fortemi dataset execution now validates the advertised capability descriptor
  and binds negotiation to it (#2242; Fortemi #1128, Fortemi React #422). AIWG
  pins the Core capability-validation 1.0.1 schema and its shared SemVer and
  wire vectors under `schemas/dataset/fortemi-capability-validation/1.0.1/`
  and reimplements the rules independently, so agreement with the producer is
  established by shared vectors rather than shared code. The execution client
  rejects an invalid or absent descriptor before preview, refuses a requirement
  the descriptor cannot satisfy without dispatching preview, rejects a reported
  decision or runtime that disagrees with the advertised descriptor, and binds
  the receipt's capability decision to the independently negotiated one. The
  live qualification report records the capability authority revision, commit,
  manifest digest, and the decision AIWG negotiated. Scope is unchanged: this
  is source-consumer adoption, not clean-installed, released, or live session
  evidence, and the suite audit remains NO-GO.
- Cockpit desktop panel and inventory entry, control-API-backed (#2547).
  `/api/health` advertises `desktop.configured` only when both the identity
  verifier and the dedicated desktop backend are configured, and the web
  app lists a Desktop tab only on that runtime gate (or
  `VITE_COCKPIT_DESKTOP=1` for local dev). Inventory shows Open Desktop on
  running instances, enabled only when the backend capability reports
  supported and ready and otherwise disabled with the backend's reason. The
  panel drives a guest session through `desktop-api` (capability, Connect
  with the backend-granted mode and a caller-owned idempotency key,
  polling) and shows loading, live, reconnecting with backoff, disconnected,
  expired, denied, guest-ended, failed, stale-incarnation, handoff-waiting
  and closing states plus cleanup status; Disconnect, Revoke access and
  Sign out guest are distinct actions; effective capabilities render from
  the backend policy only, and Observe/Take Control appear only when
  granted and stay disabled until a display transport exists. No renderer
  is embedded and no live qualification is claimed.
- `apps/cockpit/bridge/src/desktop-identity-keycloak.mjs`: a Keycloak (OIDC)
  verifier for the desktop identity boundary against the internal section9
  realm (#2545). Login evidence is signature-checked against the realm JWKS
  with issuer and exact audience pinned; every bind, status and authorization
  re-introspects the Keycloak session with the confidential client; a lapsed
  access token is refreshed once; section9 groups and `desktop:<action>`
  roles map to desktop rights; the gateway delegation is minted by RFC 8693
  token exchange; the client secret is read from a mode-0600 file at point of
  use. Back-channel logout tokens convert to issuer-scoped revoke selectors.
  Covered by an in-memory Keycloak suite; live realm and gateway
  qualification remain open.
- `llm-model-archivist`, a media-curator agent that discovers, evaluates,
  ranks, and preserves open-weight language models in original-precision
  weights (#2554). It reuses `find-sources`, `archive-acquisition`/`acquire`,
  `integrity-verification`, `verify-archive`, `provenance-tracking`, and
  `check-completeness`; the model-specific pieces ship as
  `tools/media-curator/llm-model-archive.mjs` (self-verifying
  `CHECKSUMS.sha256`, PROV-O + PREMIS `PROVENANCE.jsonld`, a verify pass that
  fails on a missing or corrupted shard) and
  `tools/media-curator/llm-model-report.mjs` (inventory validation and
  rendering, report rendering, and a lint that rejects unsourced benchmark
  figures and hub credentials). Quantized-only candidates are flagged, not
  archived. Registered in the framework manifest, the quickref discovery
  phrases, and the media-curator docs.
- `tools/release/publish-github-release-discussion.mjs` creates the stable-release
  GitHub Announcements discussion from a drafted body: it refuses to run before
  the GitHub release is published, validates the four required links and the
  no-attribution policy, reuses an existing discussion for the version instead
  of duplicating it, records preflight/request/result evidence, and finishes by
  running the verifier. The release config's
  `create_github_announcement_discussion` action now carries a `run` field
  naming it, and the `flow-release` skill treats the sidecar's
  `post_release_verification` commands as a completion gate.

### Changed

- The bounded iterative execution mode is now called the **agent loop** in
  user-facing surfaces. CLI commands `agent-loop`, `agent-loop-status`,
  `agent-loop-abort`, `agent-loop-resume`, `agent-loop-attach`,
  `agent-loop-ext`, `--agent-loop-memory` and `--agent-loop-config` are the
  primary names; every legacy `ralph*` spelling remains accepted as an alias
  and help says so. Addon documentation, skills, schemas, hooks, plugin
  manifests and framework agents now use the agent-loop vocabulary and the
  `agentic/code/addons/agent-loop/` paths (#1534).

### Fixed

- `aiwg lint` no longer silently disables a rule when the target is the
  directory the rule's glob names (#2555). Rule globs are written from the
  project root while the walk is rooted at the target, so
  `aiwg lint documentation/references --ruleset research` matched nothing and
  reported PASS while the same rules found 34 findings from the repo root. Globs
  now resolve against the target-relative path and each ancestor-prefixed form,
  so a rule selects the same files wherever the walk starts. Output names how
  many of the selected rules applied and says plainly that a run where none
  applied is not a clean result. Files git ignores are skipped by default
  (`--no-gitignore` opts back in) so regenerated trees stop producing findings,
  and `research/citation-resolves` treats a reference beside an absence marker
  (unallocated, not in corpus, skipped, retired, withdrawn, deliberately absent,
  never allocated, deduplication) as documentation of a deliberate gap rather
  than a dangling reference. Phrases that describe a broken reference, such as
  "does not exist", are not markers.
- `research/uncertainty-registered` accepts the recommended dated retraction
  whatever the length of the struck text (#2556). A struck span followed by a
  dated outcome on the same line is a completed retraction, so
  `~~<limitation>~~ **Done YYYY-MM-DD (<what closed it>).** <evidence>` no longer
  fails when the struck text carries a bold lead-in and a second sentence. An
  explicit dated closure now discharges an uncertainty outside a struck span
  too, and the fix hint names the retraction form instead of only listing
  obstacles.
- Installation identity drift no longer blocks the read-only recovery
  commands (#2559). `version`, `status` (including `--probe --json`),
  `doctor`, `runtime-info`, `discover`, `show`, and `index query|deps|stats`
  run under a recorded/actual mismatch and print the drift on stderr first;
  `version` reports a same-root method mismatch and the status probe carries
  an `installation` block with `mutations_blocked`. `update`, `refresh`,
  `use`, deployment, channel switches, and `index build` stay fail-closed.
  `aiwg discover --backend local "<phrase>"` (flag-first, as the steward
  documents it) no longer fails with "requires a search phrase". Launcher
  integration tests cover both mismatch directions.
- `aiwg doctor` no longer reports every project-local artifact as drifted
  after a clean `aiwg use` (#2560). "Deployed file differs from source" is
  now judged against the source: a deployed copy that equals its source plus
  the managed marker matches whichever of the recorded deployed hash, the
  recorded source hash, or the current source file it agrees with.
- Codex deploys respect the 8,000-char startup skill-listing cap by default
  (#2561). When a bundle's skills would push `.agents/skills/` over the cap,
  the largest non-kernel entries are placed on the standard tier
  (`.codex/.aiwg/skills/`, reachable through `aiwg discover`/`aiwg show`)
  and named in the deploy output; a plain redeploy re-places an over-cap
  deployment without `--force`. `aiwg doctor` and the post-deploy
  verification stop recommending `--force` as the budget fix; the
  unmanaged-file advisory lists up to ten files and points at a
  `--force --dry-run` preview. Override with `AIWG_CODEX_LISTING_CAP`
  (`0` disables).
- Rule deployment budgets for subagent dispatch (#2562). The always-on
  `.claude/rules/` set is reconciled against a 64K-token inline budget after
  every deploy pass: the largest HIGH rules beyond it move on demand (never
  CRITICAL), are recorded in `.claude/rules/.aiwg-rules-budget.json`, and are
  listed as binding rules in `RULES-ONDEMAND.md` with their fetch hint
  (`AIWG_RULES_INLINE_BUDGET_TOKENS` overrides; `0` disables). The startup
  scan now counts ancestor directories' `CLAUDE.md` and `.claude/rules`,
  which Claude Code inlines too, and doctor adds a `Subagent Dispatch` check
  that fails when the inlined surface leaves no room for a Task dispatch.
- `aiwg doctor`'s Permissions warning has a resolution path (#2563): a
  project with no legacy permission sources gets an informational line
  pointing at `aiwg steward permissions migrate --apply`, which now says it
  writes the initial default-deny block. Claude deploys compile bare model
  aliases to pinned variants (`sonnet` → `claude-sonnet-4-6`, `opus` →
  `claude-opus-4-7`, `haiku` → `claude-haiku-4-5`) so subagent dispatch never
  inherits a 1M-context parent; addon deploys resolve `models.json` through
  the corpus root instead of the hardcoded fallback. Source frontmatter stays
  provider-neutral; pinned ids, `inherit`, and `[1m]` opt-ins deploy unchanged.
- `aiwg regenerate --existing-project` ports operator content from provider
  startup files into the WORKSPACE.md operator block, verbatim and attributed,
  instead of writing it to `.aiwg/context/providers/` where no bootstrap
  loaded it (#2558). Links to previously migrated provider files survive
  `aiwg use` and `aiwg regenerate`, doctor reports such files as
  `provider-context-not-loaded`, and identical directives shared by two
  files are reported once per file pair (informational when the files are
  identical stubs) rather than once per line.
- The external agent-loop Pi adapter no longer opens the child's stdin to send
  an RPC-style `abort` frame. Pi 0.85.0 reads stdin commands only in
  `--mode rpc`; in `--mode json` it drains a piped stdin to EOF before the
  prompt runs, so the open pipe kept every real session from starting until
  the loop timeout fired. `rpcAbort` is now `false`, cancellation is the
  bounded TERM/KILL path, `isAvailable()` fails closed outside the qualified
  `PI_SUPPORTED_VERSIONS` range (`0.85.0`), and the launcher's TERM/KILL
  escalation timers are `unref`'d and cleared once the child settles, so a
  settled loop exits promptly. `smoke:pi:live` derives its pinned version from
  the adapter range (#2550).
- `WatchService` now records what chokidar reported about its own lifecycle
  (`ready`, armed/missing targets, error messages, the live watched snapshot)
  and exposes it as `getDiagnostics()`; the real-filesystem watcher tests
  print that snapshot instead of a bare "no events" when an event never
  arrives, and the CI Test job prints disk, inode, inotify, memory and load
  headroom (`tools/ci/runner-headroom.mjs`) before the suite so the next
  recurrence carries its environment evidence (#2553).
- `address-issues-threat-assess` no longer rejects or flags an issue because of
  the orchestrator's own prior AL CYCLE comments (#2549). Comments authored by
  the configured tracker actor that carry the cycle header are classified
  `orchestrator-status`, status prose about delivered work is classified
  `descriptive` rather than `requested`, fenced code blocks count as quoted
  evidence, and every finding and signal now carries `source` (author, comment
  id). `assess.mjs` gains `--surface` for outbound cycle comments and
  `--trusted-actor`; trusted logins resolve from `remotes.tracker_actor`. The
  corpus evaluation and every existing true-positive fixture are unchanged.

- Releases 2026.9.7 and 2026.9.9 shipped without their GitHub Announcements
  discussions because the post-release action was prose the agent was expected
  to perform by hand, left no evidence, and nothing gated completion on the
  verifier. Both discussions are now published (#198, #199); the action is
  tool-backed and verification is mandatory before a stable release is reported
  complete.
- `aiwg init` interactive provider picker now resolves registered provider
  aliases such as `dsh` to their canonical id instead of warning "Unknown
  provider"; the DeepSeek Harness guide and quickstart publish the upstream
  Node engine requirement and launcher and record the 0.1.5-rc.x upstream
  drift as fail-closed pending the release-age window (#2161).
- Pi documentation no longer describes the runtime and session adapters as
  unimplemented: the conformance and manual provider-testing guides now state
  what the delivered `pi` external agent-loop adapter and v3 session importer
  do, the CLI reference, README, and cross-platform overview name the
  trust-gated extension bridge instead of reserved extensions, and the Pi
  session page is registered in the docs manifest with a dated official
  source (#2154).

## [2026.9.9] - 2026-09-13 – "Say what is actually there"

> v2026.9.8 was tagged but never published: its npm publish failed on a test the
> release itself exposed, and the fix landed after the tag. This release supersedes it.
> The tag remains on both remotes and carries nothing.

### Added

- Declare project data classification in `aiwg.config`. `project` accepts the historical bare
  string or an object carrying `classification` (private | sanitized | public), `pii`, and
  `handling.{excerptable,publishable,mirror}`. `doctor` reports the declaration and warns when it
  contradicts the remotes — a repo declared private while a secondary remote pushes on release.
- `aiwg repo-access add`, `remove`, and `audit`. The access manifest was mandatory and
  default-deny with no write path, so registering a repo meant hand-editing JSON; `audit` reports
  git subdirectories with no manifest entry and exits non-zero so it can gate CI.
- `installation show` prints the shell step that actually resolves drift, tailored to its
  direction. `switch` and `adopt` are declaration-only and cannot change which binary is on PATH.
- `migrate --dry-run` reports, per source, how much operator content moves and to which scope,
  and flags provider-named sources carrying enough content to be a scope decision.
- A bibliographic-services reference for the research corpus: per-service operating
  characteristics, failure modes, and the OpenAlex citation-count trap.
- The bibliography resolver now extracts what it counts. Checked against real e-prints it
  returned no title on 52 of 66 entries of an ACL paper, none on a biblatex one, and "ArXiv
  preprint" as a title; it now reads acl_natbib `\href {url} {Title}`, biblatex `\field`,
  plain natbib, and — the gap the report missed — brace-delimited `.bib` fields, which had
  never parsed. Unresolved entries say so (`confirmedBy: unresolved`, `ref: null`); a title
  that matches more than one corpus REF is resolved deterministically and the twins reported
  in `ambiguous`. Titles 204/205 and years 204/205 across four dialect cases; 57 of 60
  hand-resolved sidecar edges recovered, the rest corpus-side duplicates.
- Discovery triggers on the 16 rules an agent most needs mid-task, phrased as the question
  being asked rather than the policy name — so `aiwg discover "can I commit to main"` reaches
  `delivery-policy` instead of an unrelated skill. Rules have always supported triggers; 2 of
  168 used them. `docs/development/rule-creation-guide.md` documents the mechanism and
  `npm run lint:rule-triggers` reports coverage.

### Changed

- `aiwg version` reports the binary that is executing, not the config-declared install, and
  surfaces drift inline when the two disagree.
- `aiwg refresh --dry-run` lists orphaned artifacts instead of printing only "Checking for stale
  deployments...".
- `adopt` refuses to abandon a declared install without `--yes`, showing both sides first.

### Fixed

- Stop the SessionStart hook printing its usage block into every session, and stop registering
  it twice. A no-argument invocation is now a silent no-op; help moved behind `help`/`--help`.
- Prune orphaned rules on refresh. Rules were never in scope for the target-provider prune, so
  long-lived projects accumulated every rule any past version deployed — enough to exceed the
  startup-context budget on their own.
- Stop backing up a `.claude/settings.json` AIWG created seconds earlier in the same run, and add
  the backup artifacts to the recommended gitignore patterns.
- Emit the stale-commands warning once per run naming the actual files, instead of once per
  deployed unit with an unexpanded `<command>.md` placeholder.
- `workspace-context doctor` no longer reports `unsafe-link` for relative paths inside fenced
  code blocks or inline code spans.
- Accept `main-only-blocked` as a deprecated alias for `own-branch-only`, naming the semantic
  narrowing rather than rejecting configs that were valid when written.
- Route `--help` to real usage for the `installation`, `repo-access`, and `steward permissions`
  namespaces instead of a "no detailed help" stub.
- Name the install root when the framework graph cannot be built, so the documented repair is
  run where it works rather than in a consumer project.
- Keep rule discovery triggers out of deployed startup context. Deployed rules retain their
  frontmatter, so trigger phrases would have shipped into every project — index metadata the
  reading agent has no use for, against the budget the prune above defends.
- Stop `test/unit/artifacts/discover.test.ts` overwriting the developer's user-global framework
  index. It built that graph 18 times from two-artifact fixtures with only 4 calls sandboxed,
  replacing a 4,130-artifact index with a 2-artifact one and silently breaking `aiwg discover`
  host-wide until the next rebuild.

## [2026.9.7] - 2026-09-12 – "Only what the run owns"

### Added

- Detect a bootstrap whose precedence block no longer puts AIWG rules first, and route the
  finding to `aiwg regenerate` through the steward.

### Changed

- Rank AIWG's deployed rules above provider, harness, and session directives in the generated
  WORKSPACE.md precedence block. Platform capability and safety constraints remain absolute; a
  session-level directive no longer outranks a rule marked CRITICAL. Regenerate to pick this up.
- Lead the README with natural-language requests rather than CLI invocations, keep its tooling
  interactions prompt-driven, and fix Mermaid diagram rendering.

### Fixed

- Stop `aiwg use all` from deleting another bundle's surface. The kernel-only path called the
  flat-artifact prune with an empty desired set, so every AIWG-managed agent, command, and rule
  matched as stale: `aiwg use sdlc` followed by `aiwg use all` took `.claude/agents` from 139 to
  0 and `.claude/rules` from 47 to 2, and reported success.
- Report the artifacts a deploy accounts for rather than a directory listing. Counts came from a
  readdir, so a run that wrote nothing still printed whatever sat in the provider tree and a
  no-op deploy was indistinguishable from a successful one.
- Retire skill-command wrappers whose source skill is gone, instead of leaving them advertising
  a command that resolves to nothing.
- Stop a provider-scoped refresh from pruning provider trees it was not asked to touch.
  `aiwg refresh --provider claude` had been leaving `.codex/` with zero agents while its
  commands, rules, and AGENTS.md bridge stayed intact and advertised.
- Leave git-tracked artifacts to an explicit opt-in during the cross-provider prune. Deleting a
  regenerable ignored artifact and deleting a committed file are different questions; the prune
  had answered both the same way and produced 161 staged deletions in a working tree holding
  unrelated in-flight work.
- Keep `--force` scoped to overwriting artifacts AIWG does not manage, rather than also
  authorising deletion of tracked files in a tree the run was not asked to touch.
- Treat an edge launcher redirect as aligned rather than reporting it as installation drift.
- Report divergent artifact payload as repairable instead of manual-only.
- Resolve the artifact root when writing hook traces instead of hardcoding `.aiwg`, so
  split-root workspaces record traces in the configured corpus.
- Declare AIWG ownership on the generated project quickref.
- Keep bundle agents and deploy-directory support assets in project-local deployments.
- Resolve `WatchService.start()` only once chokidar reports the watch armed, not merely that its
  initial scan finished. A file created in that window was reported by neither, so the `add`
  event was absent rather than late and no caller-side wait could recover it.
- Skip sqlite-backed test suites with a named remedy when the optional `better-sqlite3` backend
  is absent, instead of failing 61 tests across 25 files with symptoms that never name the
  cause. A default `npm install && npm test` is green; `npm run features:sqlite` enables the
  suites, and CI installs the same pinned build.

- Cover restoration-observer edge cases and import-lease ownership preservation, with per-file source coverage in CI.
- Replace untrusted fleet transport and response-decoding errors with safe diagnostics in structured and text reports.
- Include workspace discovery and retrieval in context-pack elapsed time, with deterministic timing-boundary tests.
- Strengthen memory confirmation, CLI routing, independent budgets, metrics, and cache regression assertions.
- Preserve provider JSON and TOML settings during MCP registration, escaping values and rejecting malformed input.
- Handle split UTF-8 output, child timeouts, and stdin failures in MCP CLI requests; use structured command discovery.
- Reject incomplete, fractional, unsafe, and non-finite mission limits before dispatch through CLI and MCP surfaces.
- Strengthen memory, recovery, session, provider, and documentation test assertions and fixture cleanup.

- Preserve required runtime and idempotency extension activation when forwarding mission approval replies (#2310).

- Route public mission approvals over the task's negotiated A2A transport, retaining prompt correlation,
  validating pending responses and rejecting duplicate submissions (#2310).

## [2026.9.6] - 2026-09-08 – "Verifiable test conformance"

### Added

- Expand testing-quality with source-bound conformance assessment, runner discovery and execution receipts,
  negative controls, reversible normalization, platform templates, research guidance, and SDLC agents and flows.
  Qualify real Vitest and pytest lifecycles and retain explicit limits for other platform profiles.

### Fixed

- Exercise AIWG's own test conformance workflow: restore omitted Vitest tests, split mixed contract runners,
  fail closed on validator setup errors, strengthen schema/fixture oracles, and prove multi-target control attribution.
- Reconcile real Vitest nested-suite counters independently from result-file counts.
- Execute artifact query integration on a deterministic corpus, replacing absent-corpus early returns with exact
  ranking, filtering, limit, and populated-index assertions.
- Share genuine package preparation in a required serial lane, correct coverage threshold placement, and enforce
  a measured Testing Quality library denominator with a deliberate failure control.

## [2026.9.5] - 2026-09-07 - "DeepSeek Harness, shared bundles, and controlled writing"

### Fixed

- Index validated external project-local bundles in nested members so deployment, discovery, show, and managed quickrefs agree without copying source bundles. Exclude unrelated external files and escaping payload links (#2308).
- Route artifact writes through the configured external corpus and independently verify Fortemi execution receipts.
- Drain DeepSeek Harness output before reporting successful completion.

### Added

- Session exploration workflows, recipe references, and discoverable catalog help.

### Changed

- Clarify first-use onboarding, workflow examples, provider setup, and public documentation navigation while retaining
  the full capability reference.
- Report indexed artifact access for Hermes, OpenHuman, and Antigravity when native artifact deployment is unavailable.

### Documentation

- Add the native subagent harness voice-evaluation lane and record thirty Astra/Sol cases, primary reviews, replay outcomes and comparison limits.

- Record the Gemma native-schema follow-up: format recovery, remaining edit-budget and fidelity failures, and unchanged rejection of unqualified voice revisions.

- Record forty current Qwen/Gemma expression revalidation calls, primary-reviewed passes, strict-format failures and resource/settings limits.

- Retire GPT-OSS20b from current-model qualification and retain its existing reports as historical evidence pending eligible-model revalidation.

- Record the TinyStyler negative mechanism trial and the bounded-expression/paragraph-addressing comparison, including failed proposals and unresolved cadence.

- Record the negative paired core-guidance handoff result, including factual regressions, unchanged voice acceptance and additional token cost.

### Fixed
- Protect explicit channel CTAs and required literals before generation, merging overlaps with existing code/Markdown protection while retaining final constraint checks.


### Documentation
- Publish paired Qwen/GPT-OSS channel development results, including failed slices, reused baseline provenance and the remaining qualification limits.


### Fixed
- Route negation, qualification and first-person lexical changes to explicit semantic review instead of treating wording differences as conclusive fidelity failures. Quantity, command, citation and protected-content invariants still fail closed; final reviewers can inspect a cloned assessment.


### Fixed

- Pass channel/task context into writer-profile compilation so scoped author
  preferences apply to the intended output without leaking across calls (#2301).

### Added

- Published four-policy, two-count exemplar development results and exact-token
  envelope audit with text-free receipts; no retrieval default promoted (#2295).

- Five opt-in channel structure packs with bounded local consumer adapters,
  one-post chat constraints and explicit unsupported-consumer coverage (#2301).
- Canonical writing receipts, opt-in legacy migration/rollback and a local
  `writing plan|proofread` CLI path (#2303). No publication is performed.

- Bounded voice revision, individual human edit decisions, explicit profile-learning
  proposals and undo (#2299). Reported usage and reserved budgets remain distinct.
- Writer sidecars in the existing mode resolver, truthful participating-consumer
  state and scoped shared MCP profile resources (#2300). Selection alone does
  not intercept provider responses.
- Voice evaluation design, blinding, clustered analysis and leakage checks
  (#2302). Real pilot data, human ratings and model comparisons remain required.

- Deterministic, profile-scoped exemplar selection with four budgeted strategies,
  split leakage checks and reproducible receipts (#2295). Fixture ablations
  measure selector behavior; model-quality comparison remains unqualified.
- Structured fact/intent/audience briefs and authorized proofreading with
  grounded author claims and pinned provider-launch annotations (#2296).
- Conservative fidelity review and final mandatory output-mode validation,
  including accurate attempted/retained fallback receipts (#2298).

- Opt-in writer profile sidecars with approved sample evidence, author overrides,
  lossless legacy attachments, scoped revisioned storage, controlled exports,
  revocation, and advisory output-mode compilation (#2294). Legacy voice files
  retain their existing loading behavior.

- Contextual writing diagnostics with UTF-16 spans, protected contexts,
  reasoned exceptions, explicit rule overrides and repetition review across
  words, paragraphs and documents (#2297). Legacy validator fields remain
  compatible but are labeled deprecated heuristics. The 32 labeled regression
  cases are fixture measurements, not human voice qualification.

- Natural voice evidence ledger and ownership ADR with pinned research artifacts,
  bounded claim mappings, deferred additional-source assessments, and validation
  rejecting anecdotal release thresholds (#2293). This establishes the evidence
  contract; it does not qualify generated voice quality.

- Experimental DeepSeek Harness provider (`deepseek-harness`, alias `dsh`) with
  AGENTS-first context, native filesystem skills, least-authority Cordis
  defaults, exact-version-gated headless and SDK JSON-RPC execution, raw v2
  session import, credential-reference-only OpenRouter conformance, and public
  provider/site documentation (#2160, #2162–#2167, #2290).
- Opt-in `network-analysis` addon for governed saved-PCAP/PCAPNG analysis with
  bounded TShark recipes, metadata-first evidence, stable citations, optional
  local Termshark review, framework handoffs, and deterministic conformance
  evidence (#2269–#2281).

### Fixed

- Fortemi dataset qualification discovers the consolidated execution tool,
  independently validates receipts and approved request digests, and exercises
  bounded replay, resume, journal recovery, and archive (#2242; Fortemi #1131).

## [2026.9.4] - 2026-09-05 - "Clear recovery for lightweight CLI setup"

### Fixed

- Bundled setup through `@aiwg/cli` stops before project initialization and
  explains how to install the full `aiwg` package, instead of starting an
  incomplete deployment and crashing on a missing addons directory (#2287).

## [2026.9.3] - 2026-09-05 - "Broader provider support, reliable project discovery"

### Added

- Experimental Google Antigravity CLI provider (`antigravity`, alias and
  executable `agy`) with project-scoped agents and skills, collision-safe MCP
  injection, explicit model/session routing, and a bounded offline-qualified
  headless adapter pinned to CLI 1.1.26 (#2258–#2267).
- Contributor Covenant 2.0 community standards, enforcement responsibilities,
  reporting channel, and impact guidelines ([jmagly/aiwg#186](https://github.com/jmagly/aiwg/pull/186)).
- Experimental Oh My Pi (`omp`, alias `oh-my-pi`) integration with distinct native
  resource paths, profile-aware configuration, agents, owned MCP injection,
  extension bridge, model discovery, JSON/RPC execution, bounded teams, and
  title-prefixed session imports. See the [provider guide](docs/providers/omp.md)
  for the pinned version, support limits, and removal workflow (#2244–#2256).
- Opt-in Fortemi live storage qualification now produces sanitized, durable
  receipts binding the tested revision, endpoint identity, server contract,
  complete operation inventory, mutation status, and resource bounds. Dataset
  workflows also gain a schema-first live contract preflight and durable UAT
  plan; these checks do not certify Server persistence or recovery.

### Changed

- Promoted the Hermes provider integration from experimental to stable and
  identified the `pi` provider explicitly as the Pi Coding Agent harness
  published at [pi.dev](https://pi.dev/) across current provider documentation.
- Synchronized OMP across the public homepage, provider and capability
  matrices, setup navigation, operator references, and getting-started guides.
  Together with Antigravity, the public platform list now matches 14 named
  provider integrations and no longer counts Ollama, an LLM backend, as an
  AIWG deployment provider.

### Fixed

- Existing project-local skills remain discoverable when their Fortemi Core
  project cache is missing, stale, or corrupt. Discovery falls back to the existing
  local project index, and framework deployment, refresh, and upgrade synchronize
  the project index after local bundle reconciliation (#2155).
- Portable workflows, including `aiwg-guide`, documentation consolidation,
  and semantic-memory skills, declare `platforms: [all]` across canonical and
  plugin copies. Newly supported providers can deploy them without stale
  provider allowlists silently excluding them (#2282).
- Fortemi MCP reads accept nested original/revised content, and search results
  with opaque note IDs retrieve missing path metadata before applying subsystem
  filtering. Search hydration is bounded to 50 results.
- Concurrent SQLite graph initialization now retries journal-mode and schema
  contention within the configured busy timeout and closes failed connections.
  Deterministic lock regressions and renewed source-bound benchmark evidence
  cover the change.

### Release boundaries

- OMP remains experimental at its reviewed 18.1.10 baseline. Antigravity remains
  experimental with offline conformance pinned to 1.1.26; authenticated model
  execution has not been qualified.
- Fortemi Server remains alpha and pre-certification. Live probes require an
  explicitly configured endpoint, default to read-only, and gate writes
  separately. Fortemi Core capability discovery is a separate static-cache
  path and does not require a live Server endpoint.

## [2026.9.2] - 2026-09-04 - "Pi from resources to runtime"

### Changed

- **Pi is now integrated across deployment, model selection, headless execution,
  and session intelligence** - AIWG deploys a reviewed trust-gated extension
  bridge, discovers Pi's configured backend/model catalog, launches External
  Ralph sessions with model, thinking, tools, and session controls, and uses
  bounded RPC-first cancellation (#2147, #2150, #2151).

- **Pi v3 sessions are a first-class governed source** - Authorized discovery,
  stable native IDs and tree topology, core-entry normalization, opaque future
  entries, resource limits, and sensitive tool/custom-data redaction are
  covered by provider conformance and repository importer gates (#2152).

### Security

- **Headless Pi runs fail closed at trust and tool-policy boundaries** - The
  managed extension never prompts without a TUI and blocks destructive or
  package-mutating shell calls; machine protocols keep JSONL on stdout and
  diagnostics on stderr. MCP remains explicitly unsupported in Pi core.

### Tests

- Qualified Pi Coding Agent 0.85.0 against OpenRouter using isolated agent and
  session roots. Model discovery, RPC state/abort, strict JSONL, live inference,
  and terminal `agent_settled` all passed without persisting credentials or raw
  output.

### Release boundaries

- Pi remains experimental pending its promotion gate. AIWG does not install Pi
  packages, credentials, or MCP extensions, and operator-owned settings,
  prompts, skills, extensions, sessions, and trust decisions remain preserved.


- Corrected the Pi Coding Agent package name to
  `@earendil-works/pi-coding-agent` and synchronized the provider guide,
  quickstart, CLI reference, trust policy, OpenRouter example, session/RPC
  boundaries, and upstream verification baseline with Pi 0.85.0.

### Tests

- Added pinned Pi provider and version-3 session conformance fixtures covering
  resource discovery, explicit headless trust, branches, compaction, retry
  evidence, opaque future entries, malformed JSONL, and credential redaction.
- Added an opt-in Pi/OpenRouter smoke harness that uses an ephemeral pinned
  package or reviewed source build, isolated agent/session roots, explicit
  trust, strict JSONL/RPC checks, and value-free evidence.

## [2026.9.1] - 2026-09-04 - "Governed data, broader provider reach"

### Added

- **Schema governance now has a first-class control plane** - A catalog,
  lifecycle policy, compatibility analysis, validation commands, and storage
  parity checks make schema evolution explicit and testable across packaged
  resources (roctinam/aiwg#2223, roctinam/aiwg#2227).

- **Dataset intelligence adds governed, reproducible data workflows** - The new
  addon provides source-adapter contracts, standards profiles, canonical run
  ledgers, provenance, orchestration commands, migration guidance, and
  cross-runtime conformance coverage.

- **Pi Coding Agent is available as an experimental resource-first provider** -
  `aiwg use all --provider pi` deploys a Pi-neutral `AGENTS.md`, portable Agent
  Skills, and native `.pi/prompts` templates at project or relocated user scope.
  Provider detection, capability routing, receipts, planning records, and
  end-to-end coverage are included. The public provider inventory now enforces
  12 named integrations plus a separately identified generic fallback
  (roctinam/aiwg#2148, roctinam/aiwg#2149).

- **Output modes now have a supported extension and discovery surface** - The
  output-mode registry and protected transformation runtime are exported from
  the package API, with guides for selection, custom profiles, integration, and
  troubleshooting.

- **Fortemi storage qualification now runs against the live server path** - A
  dedicated conformance gate exercises published Core receipts against clean
  PGlite and Fortemi environments (roctinam/aiwg#2194).

### Fixed

- **Release CI installs Rust from an immutable archive** - The conformance
  workflow no longer depends on a mutable installer endpoint.

- **Dataset documentation, packaging, and orchestration stay aligned** -
  Governed schemas ship with the CLI, report directories are created before
  use, source links resolve correctly, and addon commands bind to the shared
  orchestration service.

- **Provider documentation cannot silently drift from the registry** - A unit
  test compares the published provider inventory with canonical definitions and
  asserts the exact named-provider count.

### Release boundaries

- Pi support in this release covers provider identity, detection, capability
  reporting, and native resource deployment. Runtime extensions, model-catalog
  integration, and persisted-session ingestion remain future work.
- Dataset standards profiles and adapters establish governed contracts; they do
  not certify external datasets or replace operator review of source rights,
  quality, or fitness for purpose.

## [2026.9.0] - 2026-09-01 - "Cited civic workflows, safer publication"

### Added

- **Civic research and publication now have an opt-in, cited review kit** -
  Four bounded agents, eight skills, three rules, three FlowPlaybooks, fifteen
  resolvable Flow capabilities, ten schemas, ten templates, examples, and
  deployment metadata support public-source review, public-records planning,
  meeting and vote reconciliation, public-technology research, local-resource
  profiles, editorial correction, and publication QA
  (roctinam/aiwg#2213-#2222).

- **Civic contracts expose source, jurisdiction, and review fields** - Source
  registry contracts record provenance, license and terms, acquisition method,
  jurisdiction, and declared uses. CAP, GTFS, and HSDS remain vendor-neutral
  AIWG profile contracts. A control-to-source matrix links every skill to the
  primary standards and public-sector guidance that informed its design and
  records which boundaries are executable or declarative.

### Security

- **Selected declared civic conditions produce machine-readable blocks** -
  Local gates block declared access-control bypass and unresolved source
  authorization/rights; conflicted or unverified vote evidence; declared
  material claims without citations; unnamed privacy/accessibility review;
  unresolved declared corrections/deployment states; and publication packets
  lacking named exact-hash approval. Broader jurisdiction, consent,
  anti-targeting, retention, and independent-review requirements remain
  explicit human workflow rules.

### Fixed

- **Required CI workflows no longer cancel one another** - Workflow-specific
  concurrency groups isolate CI, documentation, and metadata-validation runs so
  the release gate can observe each required check independently.

- **Release publication and recovery paths are retry-safe** - Gitea npm jobs
  scope Vault route variables correctly, recovery dispatch is supported,
  duplicate release assets are replaced on retry, and GitHub signing identity
  is bound to the release tag.

- **Prebuilt release indices are reproducible** - Generated index timestamps no
  longer introduce non-deterministic package output.

- **Civic executable gates reject malformed contracts before evaluating
  policy** - Source, meeting, and publication commands validate their complete
  JSON Schemas and return the documented invalid-input exit code with bounded
  JSON-pointer diagnostics instead of allowing a partial object to pass.

- **Civic newsroom discovery resolves its shipped FlowPlaybook** - The planning
  skill and design map now reference the deployed `civic-newsroom.yaml` path.

- **Executable addon skills retain their support payloads after deployment** -
  Bundled addon installs now copy declared scripts and existing referenced
  assets into native provider skill directories. Civic gate wrappers resolve
  the installed AIWG source root when executed from a deployed Codex skill.

### Release boundaries

- Civic Action prepares structured artifacts and local findings; named humans
  retain authority for acquisition, recording, contact, submission, legal
  interpretation, identity resolution, procurement decisions, correction
  approval, and publication.
- A machine pass means only that no blocking condition was found among the
  declared, schema-valid fields. It is not legal advice, factual verification,
  standards certification, a compliance determination, or authorization to
  act. Review and hash fields are asserted metadata unless a command explicitly
  verifies them.
- Records, procurement, local-resource, and correction assets are profile and
  review contracts. Jurisdiction-specific rules and external adapters do not
  ship in this release; missing integrations perform no external action.

## [2026.8.28] - 2026-08-31 - "Governed evidence, resilient tooling"

### Added

- **Ops outputs now cross a mandatory redaction boundary** - A public text,
  stream, and nested-structured API sanitizes common and project-defined secret
  classes before responses or persistent/external sinks. Typed markers preserve
  optional length/HMAC correlation metadata, failures deny publication without a
  payload, and exceptional bypasses require a sink-enabled, scoped audit record
  (jmagly/aiwg#178).

- **Ops artifacts are classified and destination-gated** - Versioned governance
  schemas, secure kind/category defaults, inheritance, custom ordered classes,
  sink visibility ceilings, cross-repo approval checks, payload-free decisions,
  and separately gated sanitized summaries now cover repository, tracker,
  comment, export, and bundle boundaries (jmagly/aiwg#179).

- **Ops evidence has enforceable minimization and lifecycle controls** - Durable
  evidence defaults to bounded excerpts, outcomes, counts, and digests; raw
  capture requires a reason and short TTL. Category/classification/sink/tier
  policies drive summarize, redact, archive, retain, and delete actions with
  reversible holds and payload-free disposition receipts (jmagly/aiwg#180).

### Fixed

- **Output-mode selection now fails safe before persistence and execution** -
  Proposed project and session stacks are validated before state is saved,
  personal profiles follow the active AIWG user-config resolver, nested runs
  clear stale mode variables, child flags after `--` remain untouched, strict
  profile/state validation rejects malformed policy, and protected literals
  cannot be removed, duplicated, or confused with input text.

- **Ops extension YAML templates now honor their declared schemas** - IT asset,
  service, and network-state templates use strict first-class IT kinds, the
  provisioning playbook uses structured references, and all shipped ops
  extension templates resolve through manifest-declared schemas. A reusable
  all-extension conformance validator with negative reference/shape tests now
  runs in CI and reports file-plus-JSON-pointer diagnostics (jmagly/aiwg#181).

- **Development-channel build drift now fails with an actionable recovery
  path** - When a configured checkout has a compiled router but is missing the
  compiled installation manager, the launcher reports the exact `build:cli`
  command and keeps `aiwg --use-stable` reachable instead of surfacing a raw
  Node module import error (roctinam/aiwg#2212).

- **Scoped SQLite session installs now complete through the production feature
  path** - Session storage can install its optional SQLite backend through the
  same feature workflow used by deployed commands, with CI coverage for the
  package and runtime boundary (jmagly/aiwg#182).

- **A2A dual-version negotiation preserves compatible routes** - Client and
  dispatch adapters retain the legacy interface base where required while
  qualifying negotiated version-specific endpoints with codec and routing
  regression coverage.

- **Executable skills retain their release-index metadata** - Fortemi Core
  package indices preserve script entrypoints and execution flags so a skill
  discovered from the release corpus remains runnable rather than degrading to
  documentation-only metadata.

### Release boundaries

- Ops evidence governance applies at the new boundary APIs and CLI preparation
  path; existing custom integrations must call that boundary before publishing
  operational payloads.
- The SQLite feature remains optional and is installed only when selected by a
  session workflow. This release does not add SQLite to the base package.

## [2026.8.27] - 2026-08-28 - "Qualified storage scale-out"

### Added

- **Shared-server storage has executable qualification evidence** - Dedicated
  PostgreSQL and PostgREST CI jobs obtain short-lived credentials from Vault,
  run live conformance suites, and publish versioned reference evidence for
  direct and REST-backed deployments. Performance claims now fail closed when
  their evidence is stale, incomplete, or outside the declared qualification
  scope.

- **Storage migrations require semantic proof before cutover** - The migration
  coordinator now verifies logical identity, snapshot and replay integrity,
  tombstones, revision and digest continuity, parity, approval-bound cutover,
  and rollback safety across local and shared-server backends.

### Changed

- **Artifact indexes share deterministic ordering and pagination semantics** -
  Graphology, JSON, and SQLite backends now expose the same stable traversal
  order and cursor behavior, backed by the common storage conformance corpus.

### Fixed

- **Address-issues cycles restore the complete templated tracker response** -
  Native goal and resume flows now render and validate the canonical `AL CYCLE`
  comment, including required status, evidence, verification, and continuation
  details, before posting it to an issue (roctinam/aiwg#2206).

### Release boundaries

- Shared-server reference evidence covers the declared PostgreSQL and PostgREST
  qualification environments. It is not a blanket performance guarantee for
  undeclared database versions, extensions, network topologies, or workloads.
- Migration cutover remains approval-bound. Qualification evidence does not
  authorize an unattended production cutover or replace a deployment-specific
  rollback plan.

## [2026.8.26] - 2026-08-26 - "Verified dependency evidence"

### Security

- **Root, Droid Bridge, and evaluation dependency graphs resolve patched
  releases** - Lockfiles now carry patched `nanoid`, `esbuild`, MCP/HTTP,
  `js-yaml`, and related transitive packages, with protocol and YAML regression
  tests guarding the upgraded boundaries (roctinam/aiwg#2199, #2200, #2201).

- **Desktop XML dependencies clear the reported RustSec denial-of-service
  findings** - The Tauri lock graph now resolves `quick-xml 0.41.0`, and the
  desktop documentation records the application boundary and minimum safe
  version (roctinam/aiwg#2202).

- **Dependency alerts carry reproducible provenance** - Exported findings now
  include commit, workspace, manifest, lockfile digest, dependency path,
  ecosystem, direct/transitive classification, and artifact-integrity evidence.
  Validation rejects duplicate identifiers, incomplete advisories, and invalid
  patched-major claims (roctinam/aiwg#2204).

- **Obfuscated-code findings require behavioral evidence** - Actionable alerts
  must identify a file, symbol, rule, artifact hash, confidence, and excerpt or
  trace. Code shape alone remains informational, and suppressions are bound to
  an exact artifact hash plus rationale (roctinam/aiwg#2205).

### Fixed

- **Claude append-import fixture is independent of the calendar** - The
  repository conformance test uses a deliberately long inactivity threshold so
  its fixed historical timestamp cannot age into an inactive session and break
  CI as wall time advances.

- **Fortemi's package budget covers the reviewed release corpus** - The bounded
  prebuilt-index gate now accommodates the 3,705-item framework corpus while
  retaining an explicit size ceiling and packed-install smoke coverage.

### Release boundaries

- `RUSTSEC-2024-0429` remains in the optional Tauri GTK3 source graph through
  `glib 0.18.5`. Issue #2203 is explicitly deferred pending a compatible GTK4
  stack. This release does not qualify or publish Linux `.deb`, `.rpm`, or
  `.AppImage` desktop bundles; the Cockpit Bridge, browser UI, VS Code shell,
  and npm source package remain supported release surfaces.

## [2026.8.25] - 2026-08-25 - "Safe help, reliable Windows refresh"

### Fixed

- **Per-command help no longer enters command execution paths** - The CLI
  router intercepts `--help` and `-h` before hooks or handlers can mutate
  installation or project state. Refresh, Doctor, artifact verification, and
  plugin packaging keep detailed help, while commands without dedicated help
  return a safe generic fallback (jmagly/aiwg#174).

- **Windows package-manager wrappers preserve their native quoting** - Global
  updates routed through `cmd.exe` now pass `.cmd` and `.bat` payloads with
  verbatim Windows arguments, including manager paths containing spaces. This
  prevents Node from re-escaping an already quoted wrapper command
  (jmagly/aiwg#173).

- **Refresh makes package-update failures visible after recovery work** - When
  an installation update fails but framework re-deployment continues, the
  final interactive summary warns that the previous AIWG version may remain,
  and quiet mode reports `refreshed-with-update-failure` instead of a false
  success (jmagly/aiwg#173).

- **Release publication allows cold runners to finish** - Stable and
  prerelease npm publication jobs now have enough timeout headroom for
  dependency installation, the full release gate set, signing audits, and all
  three package publishes.

## [2026.8.20] - 2026-08-24 - "Portable missions, verified storage migrations"

### Added

- **Universal Harness Protocol client transport** - The experimental UHP client
  now provides validated discovery, model and harness inventory, request and
  streaming execution, cancellation, continuation, file exchange, structured
  errors, and Cockpit projection over the versioned `2026-08-11` contract.

- **One versioned Mission contract across execution surfaces** - Mission
  inventory, codecs, schema baselines, migration tooling, consumer matrices,
  and reversible backend routing now make protocol drift explicit across CLI,
  Cockpit, Flow, and persistence consumers.

- **Scalable storage backend and migration contracts** - A fail-closed
  capability matrix and `aiwg.storage-migration/v1` coordinator define logical
  identities, snapshots, atomic receipts, revision/digest resume, tombstones,
  bounded replay, parity verification, approval-bound cutover, and rollback.

- **Common storage conformance corpus** - The versioned golden dataset proves
  local JSON, Graphology, and SQLite parity for typed topology, Unicode/null
  attributes, updates, deletion/reload, traversal, and set operations with
  `npm run test:conformance:storage`.

- **Composition graphs now support guarded human-decision cycles and outcome evidence** -
  Feedback routes can require strict-decrease integer progress in addition to a
  hard iteration ceiling; approval-required nodes pause and resume from
  checkpoints; and reports expose normalized scope, duplicate-suppression, and
  node/branch/join resource evidence (roctinam/aiwg#2184, #2186).

- **Composition benchmarks now require negative controls** - Benchmark records
  keep the workload and instrument fixed while applying a deliberately wrong
  policy, and mark the measurement invalid when that control unexpectedly
  passes (roctinam/aiwg#2183).

### Fixed

- **SQLite graph persistence is hardened for sustained local use** - The
  backend now enforces safe WAL engine versions, transactional schema upgrades,
  native set operations and recursive traversal, deterministic reconciliation,
  bounded busy handling, checkpoint metrics, online backup, and multi-process
  concurrency/crash-reopen coverage.

- **Configured graph backends are exercised through the real CLI path** -
  Subprocess integration tests verify JSON, Graphology, and SQLite selection,
  status/stats visibility, persistence, and unavailable-backend failure without
  silently falling back.

- **The first valid composition graph is discoverable from the CLI** -
  Validation diagnostics print expected constants, help locates installed
  contracts and fixtures, and `aiwg composition example` prints or copies a
  known-valid starter (roctinam/aiwg#2185).

- **Stable release discussions are now verified as publication artifacts** -
  The AIWG release-plan reference requires exactly one GitHub Announcements
  discussion for each stable mirrored release and verifies that it links the
  release, npm package, versioned release notes, and CHANGELOG.

## [2026.8.19] - 2026-08-24 - "Scoped graph links, complete index visibility"

### Changed

- **Bulk provider installs are kernel-only by default** - `aiwg use all` now
  installs the compact kernel skill set on every provider and relies on
  discovery for the broader catalog. Operators who need the former fully
  copied agent, command, skill, and rule surface can request it explicitly
  with `--copy-all` (jmagly/aiwg#152).

- **Markdown links now participate in artifact graph traversal** - Indexed
  relative Markdown links create typed `markdown-link` edges when the target
  resolves to another indexed artifact in the active graph. External URLs,
  anchor-only links, image links, and files outside the active graph remain
  reader navigation only, preserving @-mentions as the durable traceability
  and provenance syntax (jmagly/aiwg#147).

### Fixed

- **Kernel-only installs remove stale managed bulk artifacts** - Re-running
  `aiwg use all` prunes legacy AIWG-managed agents, commands, and expanded
  rules—including Codex TOML agents—while preserving unmarked operator-owned
  files (jmagly/aiwg#152).

- **Global graph statistics are visible by default** - `aiwg index stats`
  now loads default-built global graph definitions before reporting aggregate
  or single-graph statistics, so graphs declared in the user AIWG config appear
  with coverage computed from their configured scan roots (jmagly/aiwg#148).

- **Symlinked artifact directories are indexed consistently** -
  `findArtifactFiles` now follows symlinked and junctioned directories with
  realpath cycle protection, skips broken links cleanly, and rejects unknown
  graph names instead of silently falling back to the project graph
  (jmagly/aiwg#149).

- **GitHub trusted-publish checkout keeps the workspace trusted** - The
  npmjs.org publish workflow preserves Git's safe-directory trust after its
  isolated package-publish checkout so follow-on release steps can continue to
  inspect the workspace.

## [2026.8.18] - 2026-08-23 - "Negotiated agents, canonical installs"

### Added

- **Optional Flow graph execution profile** - The `graph-pattern` addon now
  layers validated graph playbooks, scaffold/explain/dry-run/replay commands,
  adapter-backed execution, deterministic conformance fixtures, and Cockpit
  projection over AIWG's existing Flow and Mission substrate. Graph nodes can
  dispatch agent, tool, Sandbox, and durable-code work without introducing a
  second orchestration language (#2127-#2134).

- **Negotiated A2A 1.0 compatibility** - A2A clients, Bridge routing, mock
  executors, and terminal observers now negotiate 1.0 interfaces while
  retaining explicit 0.3 compatibility. Versioned codecs normalize messages,
  tasks, status updates, artifacts, streaming events, and webhook payloads into
  one internal mission model with downgrade-resistant interface selection.

### Changed

- **Explicit graph degraded modes and Sandbox lineage** - Graph execution now
  records policy-bound degraded outcomes, validates Sandbox retry and resume
  lineage through a versioned event contract, and documents the controlled
  Cloudflare tunnel handoff for the Flow static-site surface.

### Fixed

- **Canonical global installation preservation** - AIWG now records one
  provider-neutral installation identity with its method, root, update
  strategy, manager executable, channel, and run mode. Update, refresh,
  background maintenance, Doctor, Steward, and runtime reporting use that
  identity, fail safely on path drift, and require explicit
  `aiwg installation adopt|switch` recovery instead of silently switching
  between nvm, Homebrew, source, npm, or signed-web installations (#2157).

## [2026.8.17] - 2026-08-22 - "Runnable graphs, useful release conversations"

### Added

- **Guided GitHub release discussions** - Stable releases now open one
  idempotent GitHub Announcements discussion after publication verification.
  The post links the GitHub release, npm versions, release notes, and CHANGELOG,
  then explains practical user impact in a conversational professional voice
  instead of duplicating the full notes. The active AIWG release plan can refine
  that voice from the operator's reviewed SOUL and style profile, and discussion
  creation is a hard completion gate.

- **Graph development pattern gap audit** - A repository-grounded assessment
  maps AIWG's existing Flow, Mission, RLM, A2A, Sandbox, and Cockpit primitives
  against current graph-system practice. It recommends a graph profile over the
  existing Flow metalanguage, with state, conditional routing, guarded cycles,
  reducers, run identity, adapters, conformance tests, and a read-only operator
  view rather than a second orchestration DSL.

- **Flow domain static-site deployment plan** - A versioned, validated #2125
  bootstrap approves private `roctinam/flow.aiwg.io` on the shared
  `serve-static` origin, routes graph content under `/graph/`, rejects
  fourth-level DNS, supplies exact Caddy/volume and pinned Gitea workflow
  payloads, reserves collision-checked isolated-container ports for future
  exceptions, and records the controlled DNS/tunnel/operator handoff without
  creating repositories or changing live infrastructure (#2125).

- **Claim-gated composition policy evaluation** - `aiwg composition benchmark`
  now expands a versioned fixed-task manifest into raw records and a
  reproducible summary for single-pass, Self-Refine, parallel candidates,
  strict LCM, adaptive convergence, and budget-partial policies. The harness
  reuses topology-lab aggregation, reports success-conditioned resources and
  self-judge bias, injects six failure modes, records nine local-corpus research
  decisions, and blocks quality/efficiency claims for synthetic evidence
  (#2118).

- **Safe polyrhythmic composition pattern** - The composition-engine addon now
  ships strict 4/5 LCM and adaptive convergence profiles over one typed
  problem-mode/user-mode contract, with evidence-bound user-state handling,
  conflict and failed-beat semantics, final-only synthesis, agent-only and
  read-only-tool examples, and fail-closed high-risk/unsupported-claim policy
  (#2117).

- **Deterministic FlowGraph execution runtime** - `aiwg composition run`
  executes validated phased and multi-track graphs through an explicit adapter,
  with stable activation/invocation identities, typed reducers, bounded joins,
  optional/fallback/partial failure handling, mutation-safe retries,
  capability narrowing, replay checkpoints, provider conformance, and redacted
  requested-versus-realized resource traces. MissionConductor retains durable
  ledger and provenance ownership (#2116).

- **Provider-neutral Flow graph composition contract** - The new
  `composition-engine` addon defines strict `flow.aiwg.io/v1alpha1`
  `FlowGraph` schema and generated TypeScript types, semantic diagnostics,
  normalized adapter input, five conformance fixtures, and
  `aiwg composition validate`. The profile extends the existing Flow
  metalanguage without requiring fourth-level DNS or provider fields (#2115).

### Changed

- **Recoverable Cockpit browser bootstrap** - Installation guidance now shows
  how to mint a fresh 60-second one-time browser URL for an already-running
  Bridge, including managed-install, source-checkout, and SSH local-forward
  usage while keeping the reusable bearer off the URL.

### Fixed

- **Python-aware built-in codebase indexing** - `aiwg index build` now detects
  conventional Python manifests, package roots, `tests/`, and `scripts/` while
  preserving JavaScript/TypeScript defaults. Projects can safely replace only
  the built-in codebase graph's scan roots or extensions through the validated
  `index.graphOverrides.codebase` contract (#2123).

## [2026.8.16] - 2026-08-21 - "Verified publication completion"

### Fixed

- **Attested site dispatch integrity** - The post-publication callback now
  carries the signed setup artifact digest at the top level expected by the
  aiwg.io deployment contract. Stable publication can therefore bind the exact
  `setup.aiwg.yaml` bytes, adjacent attestation, and release manifest through
  the final site deployment without weakening the existing fail-closed gates
  (#2089).

- **Accurate project index coverage** - Index statistics now measure indexed
  entries and total files over the same source set, including `WORKSPACE.md`
  and its linked project context. Human and JSON output stay aligned, never
  report more indexed artifacts than current files, and expose missing index
  entries instead of producing coverage above 100% (jmagly/aiwg#146).

- **Fortemi conformance runner bootstrap** - The cross-project shard gate now
  selects the same digest-pinned Node 24 job image as core CI before installing
  its checksum-verified Rust toolchain, rather than inheriting a runner image
  that may not provide Node.

## [2026.8.15] - 2026-08-21 - "Verified setup handoffs"

### Added

- **Attested public setup and agent handoff** - The reviewed repository-owned
  `agentic.yaml` requires exact-byte local verification before delegating to
  `setup.aiwg.yaml`. Release dispatch binds both files to the signed tag and
  requests stable-channel attestation publication, while aiwg.io verifies the
  signed web manifest and adjacent DSSE provenance before reporting verified
  inspection status (#2089).

- **Split customer/internal tracker roles** - Project configuration can declare
  a customer-facing issue tracker, provider, and actor independently from the
  internal engineering tracker. Workspace resolution, setup, config display,
  and generated tracker guidance preserve Gitea delivery authority while
  routing customer follow-up to GitHub (#2124).

### Fixed

- **Context-aware security terminology** - Threat assessment no longer treats
  ordinary ML/NLP uses of `token` as credential probing. Credential-qualified
  terms and explicit requests to inspect or disclose authentication material
  remain blocking, with cross-surface corpus measurements and regression
  coverage (#2136).

- **Destination-aware tracker authority links** - Generated root and nested
  context documents now render the tracker configuration link relative to the
  document receiving it, so both `AIWG.md` and `.aiwg/AIWG.md` resolve the same
  source of truth (customer report jmagly/aiwg#145).

## [2026.8.14] - 2026-08-20 - "Controlled output surfaces"

### Added

- **Composable output modes** - A provider-neutral registry and runtime stack
  adds a true `unaltered` default, project/user custom profiles, existing voice
  adapters, deterministic cross-kind composition, protected-content policy,
  advisory ASD-STE and Wittgenstein-inspired examples, and invocation, session,
  and project selection through `aiwg output-mode` and `aiwg run` (#2121).

- **Explicit artifact destination policy** - Project configuration now keeps
  canonical AIWG artifacts as the source of truth and makes provider-native
  presentation/export surfaces explicit-only by default. Claude Code bootstrap
  guidance preserves canonical plans and reviews when Claude Design is
  explicitly requested, and dual output records traceable provenance (#2122).

## [2026.8.13] - 2026-08-20 - "Hermes profile-aware deployment"

### Changed

- **Native Hermes skill projection** - Hermes deployments now remove AIWG's
  provider-oriented `platforms` field and project portable source tags into
  `metadata.hermes.tags`, keeping deployed skills visible to Hermes while
  preserving portable source metadata.

- **Checksum-verified publication tools** - The npm publication workflow now
  installs pinned Cosign and Syft release binaries directly after verifying
  their SHA-256 digests, avoiding third-party action and remote-installer
  availability failures.

### Fixed

- **Profile-aware Hermes deployment** - Framework, kernel, and managed skills,
  provider paths, user scope, and project quickrefs now honor the active
  `HERMES_HOME` with Hermes-compatible path semantics, so multi-profile and
  wrapped Hermes sessions receive AIWG capabilities at the directory they
  actually scan (#2119, #2120).

- **Hermes context precedence** - Generated `.hermes.md` bridges explicitly
  route to `AGENTS.md` while matching Hermes's first-found context behavior;
  deployment counts and provider metadata now describe the same active
  profile (#2119, #2120).

## [2026.8.12] - 2026-08-17 - "Verifiable artifacts and research labs"

### Added

- **Cross-asset artifact trust lifecycle** - AIWG now exposes stable artifact
  verification outcomes, trust-root and trust-state handling, attestation
  emission, CLI verification, public schemas, adversarial vectors, and
  operational guidance across first-party asset classes (#2087, #2088).

- **Portable release-surface attestations** - Marketplace v2 bundles, provider
  transformation receipts, and signed web-release descriptors carry portable
  provenance contracts that can be verified across marketplace, deployment,
  and release boundaries (#2089, #2090, #2091).

- **Research experiment addons** - Five bounded experiment bundles add
  century-readiness review, long-context retrieval benchmarking, a
  natural-language evaluation harness, orchestration topology comparison, and
  premortem-v2 analysis with fixtures and recorded evidence (#2042, #2043,
  #2044, #2046, #2047).

- **Synthetic monitorability red team** - A dedicated addon probes whether
  orchestration and evaluation systems remain observable when labels are
  missing or monitor limits are stressed, with reproducible fixtures and
  evidence (#2045).

### Changed

- **Authenticated provider transformation inventory** - Deployment receipts
  bind transformed provider outputs to their source inventories, while doctor,
  status, and normal first-use output distinguish expected pre-receipt state
  from actionable trust failures.

- **Fortemi conformance portability** - The shard gate validates runner
  capabilities explicitly, provisions pinned Rust, and fetches receipt refs
  atomically so conformance remains reproducible across capable Gitea runners
  (#2111).

### Fixed

- **Effective gitignore detection** - Doctor and configuration checks now use
  Git's ignore engine, correctly handling broad patterns, negations,
  repository excludes, global excludes, and non-redundant remediation (#2106).

- **Deterministic delivery cleanup tests** - Steward discovery children are
  tracked and terminated on signals, process-group assumptions are removed,
  and deployment integration budgets account for their bounded subprocesses
  (#2107, #2108).

- **Self-hosted tracker configuration** - Project setup persists an explicit
  issue-provider hint for self-hosted Gitea, and repair normalizes the legacy
  `main-only-blocked` force-push policy to `own-branch-only` (#2112, #2113).

## [2026.8.11] - 2026-08-15 - "Reliable refresh and discovery"

### Fixed

- **Multi-bundle refresh preservation** - `aiwg refresh --all` now routes every
  selected installed bundle through the active package's verified deployment
  handler. Cleanup preserves artifacts owned by desired bundles on the provider
  being refreshed, deployment failures stop the cleanup pass, and a real
  four-bundle regression retains all 124 deployed Claude agents (#2102,
  GitHub #143).

- **Fresh and repeated discovery availability** - `aiwg use` now rebuilds the
  framework graph and synchronizes its Fortemi Core export as one post-deploy
  operation. Packaged prebuilt fallback validation checks the manifest, schema,
  backend, graph, checksums, and item count at the actual packaged path, so
  fresh and repeated deployments leave default discover/show usable without a
  manual sync (#2103, GitHub #142).

- **Codex dispatch-budget enforcement** - packaged Codex provider bundles now
  retain bounded dispatch metadata, keeping the kernel and quick-reference
  surface within the provider's model-visible context budget (#2099).

- **Cockpit test dependency alignment** - the nested Cockpit web package and
  both lockfiles now use the repository's Vitest 4 line, restoring deterministic
  contributor and release validation (GitHub PR #140).

- **Loaded-runner integration budgets** - doctor retains non-empty
  known-capability validation with a bounded 30-second discovery probe, while
  deployment integrations receive explicit three-minute outer budgets that can
  no longer expire before their already-bounded subprocesses (#2104).

### Changed

- **Release preview isolation** - the default deployment-preview regression now
  owns its temporary workspace and environment, preventing unrelated local
  provider state from changing release-gate results.

## [2026.8.10] - 2026-08-15 - "Deterministic release packaging"

### Fixed

- **Clean-checkout release packaging** - the global-install regression now
  materializes the gitignored Fortemi Core release index before creating its
  lifecycle-script-free tarball, then protects the pack operation with the
  shared build lock. Tag publication no longer depends on an earlier test or
  workflow step having populated generated package content (#2100).

- **Release-runner deployment verification** - provider copy-profile tests use
  a bounded three-minute subprocess budget so valid full-copy verification is
  not killed at 60 seconds when hosted release runners are under load (#2100).

- **OpenClaw target isolation** - the cross-agent compatibility mirror now
  honors the explicit deployment target instead of the provider subprocess's
  working directory, preventing isolated or test deployments from repopulating
  the AIWG checkout with the full copied skill set (#2100).

## [2026.8.9] - 2026-08-15 - "Prompt-first docs and verified setup"

### Added

- **Cross-asset authenticity research contract** - accepted a DSSE + in-toto
  Statement envelope for every first-party AIWG asset class, exact-byte digest
  and canonical-payload rules, publisher delegation/rotation/revocation and
  freshness policy, stable verifier outcomes, JSON Schemas, adversarial
  conformance vectors, and a phased implementation/runbook roadmap (#2068).

- **Devin Desktop provider selector** - `devin` is now the preferred selector
  for the existing Windsurf-compatible deployment adapter. `devin-desktop`
  remains equivalent, `windsurf` remains a deprecated compatibility selector,
  and the distinct `devin-cli` surface is still rejected explicitly.

- **Policy-boundary-aware issue composition** - issue authoring now assesses
  final drafts before tracker mutation, preserves safe drafts, gates flagged
  drafts, and splits deterministically separable rejected drafts into linked
  atomic issues. Stable segment markers and recovery envelopes prevent
  duplicates after a partial multi-issue write; `aiwg issue plan` exposes the
  same contract for local issue creation.
- **Self-verifying deployment workflow** - `aiwg use` now composes deployment,
  capability indexing, canonical context generation, and scoped verification
  into one command. Human output reports a stable readiness outcome and
  provider reload action; `--json` emits the versioned
  `aiwg.use.result.v1` envelope. `aiwg doctor --deployment` and
  `aiwg status --probe --json` reuse the same verification primitives.

### Changed

- **Release configuration reference implementation** - synchronized AIWG's
  active project release config and `aiwg-npm` sidecar with the current v1
  schemas and pre-tag CI command set. Public schema-validated examples now ship
  with the repository, so clean-clone CI cannot silently skip the dogfood
  configuration when the private project artifact corpus is detached.

- **Prompt-first public documentation** - advanced capability discovery,
  orchestration, and automation commands now live in the agent/script-oriented
  `docs/cli/` corpus. Public user pages preserve only installation and repair
  commands; generated site content replaces agent-owned command procedures with
  natural-language prompts and stable asset IDs (#1937).

- **Focused `aiwg use` completion report** - the default human-readable result
  now presents one compact summary that separates artifacts copied to each
  provider from the authoritative framework inventory indexed for discovery.
  All index artifact types are included, required core types have explicit zero
  counts, provider reload rationale moves to `--verbose`, and registry scan
  chatter is suppressed outside verbose diagnostics.

### Fixed

- **Provider skill copy-profile repair** - Codex component deployments now
  reconcile stale AIWG-managed standard skills against the global kernel
  inventory, restoring the intended 25-skill kernel/quickref surface while
  preserving operator-owned skills. Cross-provider conformance now verifies
  kernel-only, explicit full-copy, and full-copy repair behavior for every
  supported provider, and Codex documentation reflects the project-local copy
  profile (#2095, #2097).

- **Split-root workflow safety** - `aiwg artifacts path` now exposes the
  effective project artifact corpus to scripts in plain-text and stable JSON
  forms. Release and documentation-sync skills resolve configuration, evidence,
  reports, and state through that path so redirected payload cannot drift back
  into the repository-local control plane (#2099).

- **Canonical documentation synchronization** - refreshed canonical component
  sources that had fallen behind their collected public documentation, keeping
  future documentation collection deterministic (#2098).

- **Cockpit release version lockstep** - release metadata validation now checks
  the Cockpit manifest plus both lockfile version fields, preventing an
  independently published package from retaining the previous CalVer while the
  root release advances (#2096).

- **Web build dependency advisories** - advanced Vite to `6.4.3` and refreshed
  its locked Babel, Nano ID, and PostCSS toolchain dependencies, clearing the
  web workspace's npm audit findings without changing the production bundle.

- **Deployment false-success and false-failure handling** - required artifact,
  registry, index, context, and provider-wiring failures produce a non-zero
  result, advisory-only limitations remain usable, repeated installs are
  idempotent, and machine-readable failures remain valid JSON without a
  presentation prefix.

## [2026.8.8] - 2026-08-12 - "Managed project capability routing"

### Added

- **Managed project capability quickrefs** - project-local extensions, addons,
  frameworks, plugins, and providers can synthesize a compact, project-only
  kernel quickref from discovered bundle manifests. Operators can curate the
  result with `.aiwg/quickref.config.json`; legacy `.aiwg/quickref.json`
  definitions remain supported without expanding the base AIWG quickrefs.
- **Intelligent regeneration selection** - `aiwg regenerate` now inspects
  canonical workspace markers and stable project or legacy context, explains
  its evidence, and selects workspace refresh or transactional adoption when no
  branch flag is supplied.

### Changed

- **Relocated artifact control plane** - artifact moves preserve local project
  control files while discovery and synchronization follow the attached corpus.
- **CLI performance enforcement** - CI applies a stable cold-start performance
  gate with documented local reproduction and diagnostics.
- **Documentation release cadence** - scheduled documentation publication now
  checks for releasable changes every six hours.

### Fixed

- **Project-bound session lookup** - session catalog discovery stops at the
  nearest repository boundary instead of adopting an unrelated ancestor AIWG
  workspace.
- **Deterministic provider packaging** - clean plugin builds remove undeclared
  legacy skills, normalize flat skills into provider-compatible directories,
  and rewrite checkout-only self references to packaged plugin roots.

## [2026.8.7] - 2026-08-05 - "Audited activity fixtures"

### Changed

- **Claude plugin release metadata** - all 39 repository-hosted plugins and the
  marketplace catalog advance to `2026.8.7`; the externally hosted `training`
  plugin retains its independent `1.0.0` version.

### Fixed

- **npm publication boundary** - the intentional Activity v1 conformance
  fixtures are now represented in the tarball top-level allowlist, allowing the
  supply-chain audit to distinguish them from an injected package root.
- **Packaging regression prevention** - a unit test now requires every positive
  root in `package.json#files` to be declared in the audited tarball allowlist.

## [2026.8.6] - 2026-08-04 - "Governed sandbox integration and external artifact roots"

### Added

- **External artifact-root attachment** - `aiwg artifacts attach --to <path>`
  connects an existing AIWG artifact corpus without moving or overwriting either
  tree, validates the target project, writes the location pointer, and refreshes
  discovery metadata.
- **Agentic Sandbox MCP operations** - Cockpit exposes the qualified nine-tool
  fleet and activity surface with explicit authorization, completeness, and
  fail-closed contract handling.
- **Regression coverage for reorganized contracts** - exact mirrored Activity
  v1 schemas, drift checks, external-root resolution, and the credential-free
  Sandbox qualification prevent stale source locations and API assumptions from
  silently returning.

### Changed

- **Claude plugin release metadata** - all 39 repository-hosted plugins and the
  marketplace catalog advance to `2026.8.6`; the externally hosted `training`
  plugin retains its independent `1.0.0` version.
- **Sandbox compatibility evidence** - qualification is pinned to Agentic
  Sandbox `v2026.8.3` and records unavailable runtime tiers as insufficient
  evidence rather than a passing result.

### Fixed

- **Artifact discovery outside the repository** - workspace status, resource
  preflight, indexing, and synchronization now consistently follow the
  `.aiwg-location` contract after a corpus is attached.
- **Activity schema drift** - the Cockpit and Sandbox boundary now uses exact,
  mirrored schemas with a CI gate that detects upstream divergence.

## [2026.8.5] - 2026-08-04 - "Observable sandbox operations and reliable plugin delivery"

### Added

- **Session analytics and forensic evidence indices** - session import and
  reindex maintain versioned, content-free operational facts with stable source
  citations. New `sessions analytics` and explicitly authorized
  `sessions forensics` views provide filtered JSON and sanitized Markdown
  timelines without executing or exporting historical provider payloads
  (#1974).
- **Reviewed line-memory promotion** - line-memory interoperates with reviewed
  promotion workflows while preserving provenance and review boundaries.
- **Marketing design operations** - theme selection, comparison, templates,
  schemas, and a theme-manager workflow support repeatable cross-channel visual
  design decisions.
- **Governed Cockpit activity views** - coverage-first timeline and signed
  export surfaces preserve sandbox completeness, authorization, and provenance
  evidence while managed-Docker posture identifies instances that need secure
  recreation (#2011, #2012).
- **Web release revalidation contracts** - signed-resource metadata supports
  payload-bound ETag and Last-Modified revalidation, verified-cache recovery,
  structured diagnostics, and scoped CDN purge verification.

### Changed

- **Claude plugin release metadata** - all 39 repository-hosted plugins now
  advance with the marketplace release version so Claude Code refreshes cached
  payloads; the independently versioned training plugin remains external.

### Fixed

- **Standalone Claude plugin paths and discovery** - newly packaged plugin
  payloads resolve their own assets through `CLAUDE_PLUGIN_ROOT`, all declared
  skills use Claude-compatible `skills/<name>/SKILL.md` layouts, and manifests
  match their bundled skill inventories.
- **Line-memory context-pack concurrency** - reviewed batch touches again use
  the project memory lock, preventing concurrent writers from losing facts.
- **Cockpit activity error stability** - timeline and export preserve upstream
  401/403 status instead of dereferencing success-only fields, and malformed
  completeness envelopes now fail closed before reaching the UI.
- **Documentation drift** - the plugin catalog, provider guidance, paid-resource
  token names, HTTP cache behavior, theme-manager path, welcome instructions,
  and threat-policy link now match shipped contracts.

## [2026.8.4] - 2026-08-03 - "Governed missions and complete plugin delivery"

### Added

- **Complete Claude Code plugin catalog** - all 40 packaged frameworks and
  addons are independently installable from the marketplace, with cached
  bundles retaining their complete runtime-relative dependency trees.
- **Provider-neutral corpus memory ingest** - `aiwg storage import-corpus`
  previews and ingests local research text through the storage/MCP abstraction,
  preserves Markdown metadata, and skips binary attachments safely. Fortemi
  storage supports local stdio plus authenticated HTTPS/SSE Enterprise MCP
  registry entries without persisting credential values (#1508).
- **Shared-host mission admission** - mission workloads declare resource,
  isolation, and policy requirements before dispatch, with deterministic
  admission decisions and auditable denial evidence (#1566).
- **Operator decision evidence** - approvals, denials, overrides, and expired
  decisions use a canonical audit model with stable identities and sanitized
  evidence projections (#1567).
- **Durable mission controls** - pause, resume, cancel, retry, and recovery
  controls survive conductor restarts and are projected into Cockpit alongside
  approval and mission activity views (#1591, #1592, #1657).

### Changed

- **Fortemi research retrieval** - corpus snapshots and query results preserve
  curated retrieval evidence across package boundaries instead of reducing it
  to the core-only representation (#1690).

### Fixed

- **HITL approval interoperability** - drivers and consumers now use the
  canonical approval contract, preserving decision identity and lifecycle
  semantics across runtime boundaries (#1565).
- **Annotated release tag verification** - GitHub mirroring compares the
  peeled commit behind annotated tags, avoiding false mismatches against tag
  object IDs.
- **Claude trace hooks** - generated `SubagentStart` and `SubagentStop`
  commands pass the required `start` and `stop` arguments and repair stale
  registrations on refresh.

## [2026.8.3] - 2026-08-03 - "Plugin lifecycle and release reliability"

### Changed

- **MCP server dependency compatibility** - MCP SDK 1.30.0 permits the fixed
  Hono v2 server line, so the production graph deduplicates to
  `@hono/node-server@2.0.11` and removes the Windows static-serving advisory
  route tracked in #1973.

### Fixed

- **Project-local plugin removal** - removal and doctor checks compare deployed
  files with provider-transformed hashes, preventing freshly deployed skills
  from being reported as mutated while preserving later operator edits (#1998).
- **Local plugin source handling** - `install-plugin --source` now preserves the
  framework-root contract and provides supported migration guidance for
  project-local plugin wrappers instead of crashing on a path-type error
  (#1996).
- **GitHub release mirroring** - stable releases wait for and verify the
  operator-pushed signed annotated tag before release creation, eliminating the
  tag-arrival race without synthesizing tags in CI (#1988).

## [2026.8.2] - 2026-08-03 - "Git-native provenance exchange"

### Added

- **Git-native package exchange** - versioned closed envelopes bind package
  identity to canonical Git remotes, immutable commits, tree/artifact digests,
  W3C PROV, Ed25519 publisher trust, dependencies, licenses, optional SBOMs,
  and lossless Fortemi `2.0.0/full-v1` evidence. Signed federated catalogs,
  project/global indices, offline verification, portable export/import, and
  operation receipts provide decentralized discovery without treating catalog
  inclusion as endorsement (#2009).

### Changed

- **Remote package installation** - movable refs resolve to commit-keyed
  detached caches before deployment, standalone `.aiwg/plugins/` wrappers are
  discovered safely, and external payload deployment copies complete skills,
  agents, and rules for the selected provider (#2009).

## [2026.8.1] - 2026-08-02 - "Persistent memory and governed fleet operations"

### Added

- **Compound memory** - a provider-neutral addon now composes immutable raw
  intake, linked llm-wiki knowledge, reviewed line-memory facts, bounded hybrid
  context packs, registered outputs, governed canonical context, and auditable
  review/maintenance cycles. Three-session conformance proves continuity,
  provenance, hard context budgets, portable migration, and deterministic
  fallback behavior (#1999-#2006).
- **Sandbox fleet workloads and missions** - a neutral workload contract,
  durable multi-target conductor, Cockpit projections, restart-safe identity,
  bounded retries, and three-target recovery evidence support governed fleet
  operations across sandbox runtimes (#1992-#1994).
- **Paid-resource authentication** - `aiwg auth` adds OS-backed account
  storage, exact-origin authorization, account/status/logout controls, and
  signed-resource integration without exposing access material in URLs, cache
  keys, or repository state (#1995).

### Changed

- **Codex deployment reliability** - component-scoped addon sweeps preserve
  kernel skills, generated native skills include `agents/openai.yaml` metadata,
  setup reports `$aiwg-regenerate`, and Codex provider trees are added to
  `.gitignore` without changing already tracked files.
- **Development-checkout notifier routing** - the launcher resolves logging and
  update-notifier modules from the active package, and ignores cache notices
  produced by a different installed version.

### Fixed

- **Lightweight external addon workflows** - `@aiwg/cli` now ships the runtime
  needed to create deterministic standalone plugin archives and deploys valid
  project-local wrappers for their declared providers. Installations can target
  the current project or the global user scope, with the corresponding artifact
  and Fortemi indices refreshed after deployment (#2007, #2008).
- **Fleet admission and recovery** - inventory faults now fail closed, runtime
  child identities survive dispatch and restart, and daemon health semantics
  remain stable during fleet reconciliation.
- **Provider documentation drift** - Codex skill paths, RLM verification,
  regeneration syntax, addon catalog coverage, and Ops extension structure now
  match the shipped runtime contracts.

## [2026.8.0] - 2026-08-01 - "Secure external jobs and operational intelligence"

### Added

- **Session analytics and forensic evidence** - session import and reindex now
  maintain a versioned, content-free analytics index for tool, escalation, HITL,
  lifecycle, retry/quota-pressure, and anomaly facts with stable source
  citations. New `sessions analytics` and explicitly authorized
  `sessions forensics` views provide filtered JSON and sanitized Markdown
  facts and authorized forensic timelines without executing or exporting historical provider payloads
  (#1974).
- **External-trigger single-shot jobs** - the new `aiwg job validate`,
  `aiwg job render-cron`, and `aiwg job run --once` commands define and execute
  approval-gated provider work while cron, systemd timers, or Gitea Actions own
  scheduling. Runs use prompt-on-stdin execution, structured results, stable
  idempotency, locking, redacted evidence, and race-safe Gitea claims (#1985).
- **Design theme operations** - the media-marketing framework now includes a
  theme manager, schemas, templates, comparison workflows, and design QA
  guidance for reusable cross-channel visual systems.

### Changed

- **Registry-signature CI runtime** - main Gitea CI now uses the repository's
  digest-pinned Node 24/npm 11 runtime so the non-waiveable dependency-signature
  gate recognizes npm's rotated registry signing keys.
- **Fortemi shard interoperability** - shard export now defaults to the
  `full-v1` receipt contract, binds producer, converter, and consumer evidence,
  and keeps legacy core-only output available through an explicit mode.
- **Fortemi core dependency** - the supported core and receipt fixtures now use
  `@fortemi/core@2026.7.15`, with conformance and discovery gates enforcing the
  same converter lineage.
- **Truthful scheduling capability reporting** - provider matrices, daemon
  guidance, CLI references, and steward output now distinguish external
  scheduling from AIWG-owned orchestration instead of implying a resident
  scheduler exists (#1984).
- **Cockpit live acceptance evidence** - protected daily validation now waits
  for runtime re-adoption, requires an observable transient disconnect, and
  records the executor-reported version before accepting recovery (#1981).

### Security

- **Windows static-asset traversal defense** - AIWG serve now uses
  `@hono/node-server@2.0.11`, a fixed v2 line for
  `GHSA-frvp-7c67-39w9`. A regression rejects percent-encoded Windows
  backslashes before they can resolve outside the configured static root
  (#1973).
- **Production dependency floor** - minimum compatible versions now include
  current fixes for Hono, MCP SDK, js-yaml, ws, yaml, glob/minimatch, and their
  routed validator dependencies. Chokidar moves to v4 to remove the vulnerable
  picomatch v2 chain. SDK 1.29 still retains a transitive Hono node-server v1
  advisory; SDK 1.30 fixes that route but remains blocked by the seven-day
  minimum-release-age policy (#1973).
- **Cockpit launch credentials** - reusable launch material is no longer placed
  in URLs; scoped handoff and transport state keep it out of history, referrer,
  UI, and routine logging surfaces (#1968).

## [2026.7.25] - 2026-07-31 - "Target-native managed session directories"

### Fixed

- **Cockpit managed-session working directories** - The Bridge now honors the
  executor-reported target cwd for host, container, and VM sessions, with
  `/home/agent` as the compatibility fallback for older container/VM inventory.
  Protected daily validation checks the new cwd invariant on the candidate
  phase while retaining upgrade and rollback coverage for immutable baselines.
- **Cockpit Codex live workload** - Gate-owned workspaces can run the bounded
  Codex discovery probe outside a Git checkout without weakening read-only
  sandboxing.

## [2026.7.24] - 2026-07-29 - "Sandbox runtime readiness and setup manifest CLI"

### Added

- **Cockpit provider-aware VM fast start** - Inventory now gates VM
  snapshot/checkpoint, restore, fork, and warm-pool controls from sandbox
  provider capabilities, sends non-cold VM launches through the unified
  `runtime_options` contract, polls operation status to terminal state, and
  records Bridge audit evidence without exposing executor credentials or host
  secret material (#1843).
- **Cockpit sandbox runtime readiness** - Cockpit now consumes sandbox runtime
  contract fixtures for GPU/VFIO posture, Apple Silicon runtime posture, sandbox
  MCP discovery, local container lifecycle fallback availability, and mTLS
  readiness so new sandbox runtime options degrade by advertised capability
  instead of hard-coded runtime assumptions.
- **Cockpit sandbox MCP projection** - Telemetry now renders sandbox MCP
  discovery metadata, and the Bridge exposes a scoped proxy path that requires a
  separate MCP principal token file before forwarding MCP traffic.
- **Setup manifest CLI** - `aiwg setup-generate`, `aiwg setup-validate`, and
  `aiwg setup-run` now expose the `setup.aiwg.io/v1` manifest flow from the CLI,
  with generated starter assets, schema-backed validation, dry-run planning, and
  discovery coverage for installer workflows.

### Changed

- **Codex project-local skills** - Codex deploy now writes project-local addon
  skills to the native `.agents/skills/` path, keeps `.codex/.aiwg/skills/` as
  the indexed artifact tier, and prunes the deprecated `~/.codex/skills/` path
  so slash-command skill listings no longer duplicate AIWG kernel skills.

### Security

- **Sandbox transport posture** - Cockpit surfaces mTLS local-CA readiness,
  bootstrap posture, and compatibility/degraded transport states from the
  sandbox registry without copying executor bearer material into browser state,
  logs, reports, or audit payloads.
- **Local lifecycle fallback policy** - Docker CLI reconnect/destroy fallback is
  now explicitly opt-in for local development, and libvirt reconnect fallback is
  automatic only on Linux unless the operator enables the non-Linux fallback.

## [2026.7.23] - 2026-07-28 - "Complete package manifest publication recovery"

### Fixed

- **Published package allowlist** - recognize the deliberately shipped
  `schemas/`, `setup.aiwg.yaml`, and `vscode-extension/` package roots. The
  signed `v2026.7.22` publication stopped at the tarball supply-chain gate
  before either registry accepted a package; this patch preserves that gate
  while allowing the reviewed package contents to publish.

## [2026.7.22] - 2026-07-28 - "Configurable threat policy and complete capability discovery"

### Added

- **Agentic install, repair, and upgrade flow** - a public
  `setup.aiwg.io/v1` manifest gives any supported provider one canonical,
  copy/pasteable installation contract. It inspects Node/npm and PATH health,
  repairs stale or duplicate published installs with approval, preserves
  source-checkout development mode by default, deploys `all`, builds indices,
  regenerates provider context, and verifies engagement before declaring
  success.
- **Configurable threat-assessment policy** - projects can select `off`,
  `audit`, or `enforce`, use built-in or custom composable profiles, and apply
  isolated policy to issue, pull-request, review, outbound-comment,
  release-note, and handoff surfaces. Typed config, schemas, fail-closed
  validation, deterministic evidence, and narrow attributable risk acceptance
  make the applied rule and action auditable (#1938).
- **Discoverable LLM Wiki operations** - the addon now has a canonical
  operational driver, so capability discovery can route users to its setup,
  ingest, query, and maintenance workflows instead of exposing an inert bundle
  (#1957).

### Changed

- **Starter guidance** - the root and published package READMEs now lead with
  the same agentic installer and manual fallback. Restarting the provider is a
  verified compatibility fallback after indexing and regeneration rather than
  a routine first-run requirement.
- **Complete component discovery coverage** - every shipped framework, addon,
  extension, plugin, and packaged operational component must resolve to an
  indexed driver or an explicit exemption. CI emits a coverage report and
  fails when a component becomes undiscoverable (#1958).
- **Session import lifecycle evidence** - imported provider histories preserve
  origin timelines, terminal lifecycle states, and relocation evidence across
  supported session adapters, with regression fixtures covering the normalized
  contract.

### Fixed

- **Release manifest binding** - signed web-release manifests bind to the exact
  signed-tag commit, preventing a later branch head from being substituted
  during publication.
- **Release CI dependencies** - publish tests install the optional SQLite
  backend without weakening the minimum-release-age policy used by dependency
  gates.
- **Threat-assessment false positives** - negative, quoted, documentation, and
  explicit out-of-scope secret warnings no longer become requested credential
  probing under the balanced profile, while malicious variants remain
  detected (#1922, #1938).

### Security

- **Surface-aware forge-content gates** - one provider-neutral engine now
  assesses untrusted issue, PR, diff-summary, review, release, and handoff
  content before it influences execution or is amplified through maintainer
  communication. Independent repository authorization and platform safeguards
  remain additive (#1938).

## [2026.7.21] - 2026-07-27 - "Portable skills, session intelligence, and conversational guidance"

### Added

- **Secure Agent Skills lifecycle** - AIWG can validate, import, inspect,
  activate, update, deploy, export, diagnose, and uninstall portable Agent
  Skills directories. Local and pinned-Git imports preserve resources without
  executing scripts, bind trust to the exact source and digest, reject unsafe
  paths and collisions, and project provider-compatible bundles with retained
  provenance and AIWG metadata sidecars (#1875-#1881).
- **Cross-provider session intelligence** - the new `aiwg sessions` catalog
  imports normalized, redacted session evidence from Claude Code, Codex,
  Copilot, Cursor, Factory, Hermes, OpenCode, OpenClaw, OpenHuman, Warp,
  Devin Desktop/Windsurf, and a declared generic interchange. A versioned JSON
  CLI covers source discovery, import, list/show, scoped FTS5 search, tagging,
  relocation, reindexing, health, audit, tombstone/restore, and terminal purge
  workflows (#1898).
- **Review-gated session memory** - policy-approved extraction produces cited,
  versioned candidates rather than durable memory. Explicit review, security
  acknowledgment, consumer selection, preview, confirmation, lineage receipts,
  conflict handling, supersession, revocation, and idempotency guard the
  promotion path. Optional semantic backends require a scope-bound preview and
  approval; local lexical search remains the default (#1898, #1935).
- **Line Memory addon** - a small plain-text project memory retains bounded,
  recency-ordered facts with add, list, search, touch, prune, and safe
  project-local configuration commands. Retrieval is deliberately bounded and
  the backing file is never injected wholesale into provider startup context
  (#1922).
- **Agent/operator documentation corpus** - deterministic CLI, provider,
  discovery, onboarding, Node/npm setup, diagnostics, and recovery references
  now have stable IDs under `docs/agents/`, remain in installed and signed
  release reference artifacts, and are excluded from the public end-user site
  (#1937).

### Changed

- **Conversational onboarding** - public getting-started, quickstart, provider,
  and framework journeys now teach the preferred sequence: install AIWG,
  deploy the complete system with `aiwg use all --provider <provider>`, reopen
  the provider, invoke `aiwg-regenerate`, and verify the connected project.
  Agent-owned commands are presented as agent/operator execution detail, with
  explicit approval, outcome, evidence, and recovery expectations (#1937).
- **Session conformance and performance gates** - required CI now installs the
  optional SQLite backend, proves all repository/provider suites ran with zero
  skips, and preserves production-path import, search, metadata, extraction,
  bounded-failure, and memory evidence. Provider support is tied to fixtures,
  limitations, documentation, and executable conformance rather than a
  capability claim alone (#1932).
- **Fortemi shard lifecycle projection** - index exports carry lifecycle,
  mutation, and state-transfer semantics through the current `core-v1`
  producer/consumer receipts, with AIWG pinned to `@fortemi/core@2026.7.14`
  (#1892).

### Fixed

- **Citation edge normalization** - citation sidecar parsing accepts shifted
  and recognized table variants, distinguishes declarations from canonical
  graph edges, and reports edge statistics without conflating the two
  (#1939, #1940).
- **NLP production commands** - the `nlp-prod` addon again ships executable
  modules for new, status, add-step, eval, estimate-cost, optimize, and
  productionize operations; manifest wiring, doctor diagnostics, and
  integration coverage prevent declared commands from disappearing (#1923).
- **Codex skill context budget** - Codex uses the canonical shared
  `.agents/skills/` projection and deployment conformance prevents duplicate
  skill surfaces from exhausting the context budget (#1884).
- **Deterministic CI fixtures** - daemon HTTP tests now ask the operating
  system for an available port, and Git-history peak-day fixtures use a fixed
  timestamp so concurrent processes and UTC midnight cannot cause release-gate
  failures.

### Security

- **Hostile session-content containment** - imported transcript content remains
  inert data through structural and model-backed extraction. Schema, evidence,
  span, scope, Unicode, active-content, and instruction-like checks reject
  unsafe candidates; suspicious accepted candidates require explicit risk
  acknowledgment and are encoded so they cannot alter promoted document
  structure (#1935).
- **Authorized lifecycle and deletion** - workspace/provider scope is enforced
  before session search and snippets. Tombstone is reversible, purge is
  preview-first and terminal only after explicit confirmation and dependent
  disposition, and content-free receipts preserve accountability without
  retaining transcript text or source paths (#1898).

## [2026.7.20] - 2026-07-26 - "Portable project resources and measured discovery"

### Added

- **Measured operational discovery** - a versioned 80-query relevance corpus
  and `aiwg index eval-discovery` benchmark now cover all eight broad
  capability types. The benchmark reports ranking quality, hard-negative
  intrusion, latency, index size, and memory across production and experimental
  retrieval paths; the recorded decision retains lexical discovery until a
  candidate clears the confidence and representation gates (#1819).
- **Provider kernel conformance** - integration coverage now verifies every
  supported provider deploys the full canonical kernel skill inventory and no
  standard skills, keeping the always-visible skill surface aligned across
  Claude, Codex, Copilot, Cursor, Factory, Hermes, OpenClaw, OpenHuman,
  OpenCode, Warp, and Windsurf.
- **Project quickref deployment coverage** - unit tests now lock each supported
  provider to its expected project-local quickref destination.
- **Local media transcription adapters** - media-curator transcription and
  diarization skills now document and provide local adapter scripts, with
  framework, plugin, and quick-reference surfaces kept in sync.

### Changed

- **Portable project artifact resolution** - remaining context, storage,
  configuration, MCPsmith, Toolsmith, update, and project-local extension paths
  resolve through the shared artifact-root model. Status and help output expose
  the resolved root, and migration records honor `AIWG_ARTIFACTS_PATH` (#1857).
- **Model-aware provider bootstrap** - generated guidance assesses non-trivial
  work for bounded decomposition, selects the appropriate worker wrapper,
  enforces provider concurrency caps, and accurately qualifies native,
  compiled, global-only, and unsupported behavior (#1862).
- **Kernel inventory documentation** - architecture and discovery docs now
  report the current 24-skill kernel surface, including routing maps and
  self-maintenance branches.
- **Project-local plugin lifecycle** - standalone packaging, promotion,
  removal, discovery, and update behavior now share validated project-local
  paths and package contracts.
- **Project corpus smoke gates** - real-corpus artifact tests now distinguish
  partial public runtime `.aiwg` state from the full private SDLC corpus, while
  preserving the full-corpus assertions when requirements, planning, security,
  and testing assets are present.
- **Documentation reconciliation** - the release code-to-docs pass refreshed
  eight managed framework and addon documentation copies from their
  authoritative component sources.

## [2026.7.19] - 2026-07-23 - "Complete package documentation and release verification"

### Changed

- **Released Core 2026.7.13 shard boundary** (#1870) — AIWG now pins the
  published `@fortemi/core@2026.7.13` package and public
  `@fortemi/core/aiwg-index-shard` entry point. Blocking receipts cover the
  regenerated `core-v1` archive and a deterministic, lossless
  `2.0.0/full-v1` consumer fixture; full-v1 advertisement remains disabled
  until the independent Fortemi runtime and destination gates close.
- **Full dedicated lightweight CLI README** — `@aiwg/cli` now ships a
  standalone npm-quality README covering distribution choice, signed web
  resources, discovery and lookup, version pinning, caching and offline use,
  the JavaScript API, security, scope boundaries, migration, troubleshooting,
  development, and support. A cross-package regression prevents any published
  AIWG package README from returning to stub-level documentation.
- **Deprecated npm bootstrap tag cleanup** — the npm trusted-publication
  workflow now exposes a maintenance-only path that removes the historical
  `@aiwg/cli@bootstrap` dist-tag using the existing narrowly scoped package
  management token without republishing release artifacts.
- **Dependency-safe Gitea mirror verification** — release verification now
  clean-installs the full, lightweight CLI, and Cockpit tarballs resolved from
  Gitea while leaving third-party dependency resolution on npmjs.org. Generated
  Gitea release notes and operator documentation use the same tarball-URL
  pattern because Gitea's bundled npm registry is a package store, not an
  npmjs proxy.

## [2026.7.18] - 2026-07-23 - "Web-first CLI and packaged Cockpit"

### Changed

- **Zero-configuration lightweight CLI** — installed `@aiwg/cli` binaries and
  its exported CLI API now select the signed `stable` web resource channel for
  `discover` and `show` when no source flags are supplied. The full `aiwg`
  package retains its legacy local-corpus default, and explicit
  `--resource-source` / `--aiwg-version` choices continue to override either
  package default.
- **Bounded cold web fetches** — the total signed release-resource request
  timeout is 60 seconds, accommodating first-run manifest and Fortemi index
  downloads while retaining a finite failure bound.

### Fixed

- **Self-contained Cockpit package** — `@aiwg/cockpit` now builds and includes
  its production React UI during `prepack` from an isolated temporary workspace,
  clears inherited npm dry-run and publish-registry settings before installing
  public build dependencies, atomically stages the result under a cross-process
  lock, includes its MIT license, starts correctly through npm's global binary
  symlink, and handles a missing optional `agentic-mgmt` executor without
  crashing.
- **Complete lightweight CLI package metadata** — `@aiwg/cli` now includes the
  repository MIT license and its README documents the no-flag web workflow.
- **Installed-package regressions** — package tests exercise configuration-free
  CLI binary/API web discovery and lookup, legacy full-package local behavior,
  Cockpit symlink launch and compiled UI serving, missing-executor startup, and
  package allowlists.

## [2026.7.17] - 2026-07-22 - "Portable resources and lightweight CLI"

### Added

- **Relocatable project artifact root** — the CLI now honors `.aiwg-location`
  and `AIWG_ARTIFACTS_PATH` across project indexing, project-local bundles,
  quickrefs, workspace context wiring, local issue state, memory/knowledge
  stores, serve identity config, and related runtime state. `aiwg artifacts
  move --to <path>` moves or renames the artifact root, writes the pointer,
  updates local ignore rules, and reindexes.
- **Project-local bundle search paths** — `projectLocal.searchPaths` in
  `aiwg.config` and `AIWG_PROJECT_LOCAL_PATHS` let operators add custom addon,
  extension, framework, plugin, and provider roots without moving the main
  project corpus.
- **Experimental web-backed `discover`/`show` slice**
  ([#1848](https://github.com/jmagly/aiwg/pull/1848),
  [#1849](https://github.com/jmagly/aiwg/pull/1849),
  [#1850](https://github.com/jmagly/aiwg/pull/1850),
  [#1853](https://github.com/jmagly/aiwg/pull/1853)) —
  `aiwg discover` and `aiwg show` now support `--resource-source` (`local|web|auto`),
  exact-or-channel `--aiwg-version`, and `--offline`; web mode uses signed
  release manifests plus `@fortemi/core` query against the v2 export, while `show`
  caches verified resource bodies for warm offline reads.
- **Supported installed-package API and conformance gate** (#1853) — package
  consumers can import the CLI router and signed resource helpers from `aiwg`
  or `aiwg/resources`. The packed-install regression exercises that public API,
  the real installed CLI, legacy configuration, local packaged resources,
  signed web search/show, and warm offline cache behavior.
- **No-project global bootstrap** (#1872) —
  `aiwg use <framework> --provider <name> --global` installs framework and
  kernel assets into verified provider user paths while generating only
  lightweight context/bootstrap files in the current project. The existing
  `--scope user` behavior remains an additive project-plus-user mirror.
- **CalVer-locked lightweight CLI package** (#1847) — `@aiwg/cli` now packages
  the compiled CLI/API runtime without the bundled corpus, documentation,
  templates, or precomputed local indices. Its version and runtime dependency
  set must exactly match the main `aiwg` package, and both npm registries build,
  publish, and verify it alongside the full and Cockpit distributions.

### Changed

- **Full-package size ceiling** — raised the compressed `aiwg` package budget
  from 22,000 KB to 23,000 KB for the signed web-resource runtime, portability
  support, and precomputed release-discovery assets added in this release. The
  separate file-count, unpacked-size, and Fortemi index budgets remain in place.

### Fixed

- **Concurrent package index generation** — Fortemi prebuilt builds now use a
  cross-process lock and publish complete generations through a staged swap,
  preventing concurrent npm packaging from capturing a missing or partial
  framework index.

## [2026.7.16] - 2026-07-21 - "Workspace context and provider orchestration"

### Added

- **Live-state provenance for operational memory** (#1827) — Fortemi v2
  records can preserve allowlisted tracker/repository observations, classify
  them as fresh, historical, superseded, contradicted, or needs-source, expose
  currentness and live-recheck requirements in query output, and carry the
  contract losslessly through portable Knowledge Shards without serializing
  credentials or URL query material.
- **Cockpit daily Linux operator gate** (#1842) — a single fail-closed command
  now composes protected-executor host/container UAT, explicit authorization
  failures, managed-PTY working-directory and scratch-mutation proof, transient
  and restart recovery, previous-stable/candidate upgrade and rollback hooks,
  scoped cleanup, immutable version evidence, and secret-scanned deterministic
  JSON/Markdown reports. Executor credential-file paths are also removed from
  Bridge error responses. VM and Apple remain visible non-blocking preview tiers.

- **Existing-project context extraction** (#1830) —
  `aiwg regenerate --existing-project` previews or atomically applies a bounded,
  source-attributed project snapshot inside `WORKSPACE.md`, migrates active
  provider roots (including `AGENTS.override.md`), excludes generated framework
  and spillover content, refuses credential/conflict hazards, and emits an exact
  rollback command. A third linked branch skill documents the workflow.

- **Agentic model-wrapper routing and UAT** (#1831) — Steward emits a
  capability-bound, provider-compiled launch envelope for deterministic,
  economy, standard, and premium work; exact capability resolution contributes
  a stable id and packaged provenance; and a repeatable agentic UAT plan covers
  routing, deployment, live subagents, regeneration, and defect handling.
- **External research incorporation audit** — three independently routed model
  wrappers evaluated 1,901 local research records and produced a deduplicated,
  evidence-graded portfolio of 155 candidates for future AIWG work.
- **Explicit regeneration branches** (#1829) — `aiwg regenerate --workspace`
  maintains the canonical context graph while `--full-inject` provides the
  legacy inline compatibility path. The selector skill links to dedicated
  branch skills and conflicting or unknown options fail closed.
- **Canonical cross-provider workspace context** (#1811) — new projects create
  a protected `WORKSPACE.md` graph; provider definitions now declare verified
  loader contracts; `workspace-context audit|migrate|rollback|doctor` provides
  conflict-aware, credential-gated, atomic and reversible legacy migration;
  regeneration, deployment, doctor, and indexing share the same implementation.

- **Process-aware runbook discovery** — procedural Markdown and declarative
  runbooks are indexed as a discrete `runbook` type alongside YAML flows,
  retain their original document/template source type, and participate in
  local, static Fortemi, MCP, fallback, user-graph, and finder discovery.

### Changed

- **Structured operational search metadata** — flows retain their exact
  workflow kind and contribute bounded action, verification, rollback,
  inventory, target, and step language to lexical and embedding inputs.
  Extractor revisions now invalidate stale incremental entries independently
  of the stable index schema version.
- **Testing artifact layout** — durable plans, protocols, and deterministic
  fixtures remain tracked while generated reports, logs, and dashboard state
  move under the ignored `.aiwg/testing/outputs/` directory.

- **Deterministic Fortemi shard conformance refresh** (#1797) — AIWG now pins
  the published `@fortemi/core@2026.7.11` converter. The representative
  `core-v1` fixture is byte-reproducible across independent exports, while the
  immutable receipt continues to prove clean PGlite and Fortemi server
  import/re-export with zero undeclared loss.

### Fixed

- **Cockpit protected-executor authentication** (#1841) — the Bridge now reads
  a mode-restricted token file for centralized authenticated REST/A2A calls,
  preserves upstream 401/403 failures, reloads rotations without restart, and
  proxies PTY WebSocket upgrades so long-lived executor credentials never enter
  browser state or attach URLs.
- **Cockpit transient auto-recovery** (#1763) — the global status now shows
  `Reconnecting…` during Bridge/executor or SSE gaps, retains explicitly marked
  last-known counts, retries with bounded backoff, and refreshes all mounted
  live-data views when the connection returns without a page reload.

- **Release config schema parity** — release steps may now use a
  channel-dependent command without also declaring an unused plain `run`
  command, matching the stable npm dist-tag configuration.
- **Clean-checkout release validation** — release plans now build the CLI
  before integration tests invoke it, avoiding false failures when `dist/` is
  absent from a fresh checkout.
- **Deterministic test resource use** — Vitest now bounds worker concurrency
  and exercises file watching through polling so shared-host inotify limits and
  aggregate database contention do not create false release failures.
- **Canonical SDLC orchestration routing** (#1839) — the orchestration rule,
  kernel/project context templates, core prompt, architecture guidance, and
  new-project output now treat skills and referenced playbooks as authoritative,
  route through `sdlc-quickref` and `aiwg discover` → `aiwg show skill`, and
  describe slash commands as provider adapters rather than Claude-specific
  workflow definitions. Regression coverage prevents command-first guidance
  from returning to the packaged rule and assembled context.
- **Strict Steward route option parsing** (#1834) — value-bearing routing flags
  now reject end-of-input and a following option token with usage status instead
  of consuming another flag as data or emitting a misleading launch envelope.
- **Root context ceiling after workspace adoption** (#1836) — authorized
  existing-project regeneration replaces stale oversized provider roots with
  minimal linked adapters while preserving their bodies under
  `.aiwg/context/providers/`.
- **Characterization test isolation** (#1835) — the mutating `--new` alias
  now runs in a disposable project and explicitly verifies that the repository
  `WORKSPACE.md` state is unchanged.
- **Model-wrapper deployment verification** (#1832, #1833) — `aiwg use`
  validates wrapper identity, role/tier metadata, Codex model/effort pins, and
  Claude semantic aliases instead of accepting filenames alone; Steward now
  rejects missing or type-mismatched capabilities before creating a route.
- **Provider-aware model compilation and authoring** (#1821, #1822, #1823,
  #1824, #1825, #1826) — model audit and resolution now consume the effective
  dynamic catalog; AgentSmith emits compiled Codex TOML; agent, skill, and
  command generators use canonical cheap-first role/tier policy; and Steward
  routes model catalog and escalation questions through the supported CLI.
- **Flow namespace false positives** — workflow indexing now accepts only the
  declared Flow/Workflow/Ops resource families instead of treating every YAML
  document under an `ops.aiwg.io` namespace as a flow.

## [2026.7.15] - 2026-07-20 - "Windows portability fixes"

### Fixed

- **Windows Claude Code hook execution**
  ([jmagly/aiwg#133](https://github.com/jmagly/aiwg/issues/133)) —
  generated hook commands now use forward-slash script paths on every host,
  preventing Claude Code's Windows shell parser from collapsing backslashes
  into invalid `MODULE_NOT_FOUND` paths. Redeployment also repairs existing
  AIWG-managed backslash commands.
- **Windows shared graph index location**
  ([jmagly/aiwg#132](https://github.com/jmagly/aiwg/issues/132)) — shared index
  paths now fall back to Node's cross-platform home-directory resolver when
  `XDG_DATA_HOME` is unset, instead of creating a literal
  `undefined/.local/share` tree inside the project.

## [2026.7.14] - 2026-07-20 - "Provider-aware model routing and Fortemi conformance"

### Added

- **Published Fortemi shard conformance receipt** (#1797) — exact
  `@fortemi/core@2026.7.9` output is preserved unchanged and exercised through
  clean PGlite and Fortemi server import/re-export paths. A digest-pinned
  `core-v1` fixture, strict capability/loss receipt, five zero-mutation failure
  cases, and blocking clean-checkout CI establish the profile-scoped boundary.
- **Additional native model discovery decisions** (#1815) — OpenCode and
  OpenClaw now join Codex with documented non-interactive discovery adapters,
  runtime provenance, normalized results, and classified failure handling.
  Every provider has an executable implemented-or-unsupported decision.
- **Public model-feed decision record** (#1816) — AIWG will not operate a
  hosted/nightly catalog until authoritative entitlement-neutral sources and
  publication safety gates exist; remote feeds remain explicit operator
  configuration and never become a deployment dependency.
- **Provider inventory and dynamic model sources** (#1812, #1813) —
  `aiwg runtime-info --providers` distinguishes configured, deployed,
  detected, available, and active providers with scoped evidence.
  `aiwg models sources|refresh` adds provenance-aware native/public/cache/static
  resolution; Codex uses app-server `model/list`, while deployment remains
  offline and consumes only a fresh cache or committed fallback.
- **Cross-provider model worker wrappers** (#1814) — reasoning, coding, and
  efficiency workers now have exact native, semantic-hint, inherited/global,
  or unsupported output assertions across all eleven providers without
  launching provider sessions.
- **Safe model-management command family** (#1804) — `aiwg models` now supports
  audit, list, resolve, set-default, selected/bulk set, validate, and legacy
  migration operations with typed selectors, JSON/dry-run output, atomic
  writes, provider compilation results, and target-relative project config.
- **Provider-neutral skill model policy** (#1803) — skill `commandHint` now
  carries role/tier/effort intent through both command-generation paths,
  deterministically migrates legacy hints, compiles requested Claude skill
  controls natively, and reports degraded targets without pretend fields.
- **Provider model capability registry and schemas** (#1802, #1805) — a dated
  11-provider registry now records agent, skill, and global child controls,
  identifier syntax, inheritance, fallback, configuration targets, and
  verification methods. Exact model IDs live in a separately refreshable
  catalog with status, observation, and staleness metadata. Versioned schemas
  cover canonical policy, capabilities, catalog mappings, and compatibility
  input.
- **Typed model-policy compiler diagnostics** (#1802, #1805) — provider
  compilation reports `native`, `compiled`, `inherited`, `global-only`,
  `informational`, or `unsupported`, omits unenforceable fields, and emits
  stable diagnostic codes for unsupported surfaces, effort degradation,
  unverified/deprecated overrides, and stale catalogs.
- **Tracker label taxonomy and workflow semantics** (#1789) — project config can
  map stable semantic roles to Gitea, GitHub, and local label names, including
  human/blocking and resume behavior. Read-only validation reports missing,
  duplicate, conflicting, and unavailable labels; issue workflows document
  semantic filtering and transient-label transitions without implicit
  provisioning. `aiwg config validate --project` exposes these diagnostics,
  including optional provider label-catalog availability checks.
- **Actionable address-issues threat preflight** (#1780) — threat reports now
  preserve paragraph-level evidence and emit verdict rationale, threshold
  explanation, operator remediation, conservative-policy context, and a
  ready-to-post cycle-comment payload.
- **Project-local quickrefs** (#1788) — projects can commit
  `.aiwg/quickref.json`, preview deterministic generation with
  `aiwg quickref generate --project --dry-run`, and deploy the resulting
  always-visible orientation skill through provider kernel or emulation paths.
  `aiwg use` refreshes it, ownership markers make stale pruning safe, and
  `aiwg doctor --project-local` validates source and deployment drift.

### Changed

- **Project-dedicated repository authority** — AIWG ordinary commits, release
  tags, and Gitea transport now use three separate project credentials held in
  OpenBao. Repository-local identity is `roctinam`; vault-backed commit and push
  adapters fail closed on fingerprint or authenticated-account mismatch.
- **Observed Codex model routing** (#1185) — bounded live Codex CLI probes
  replaced ChatGPT-incompatible `gpt-5.3-codex` and
  `gpt-5.1-codex-mini` defaults with observed `gpt-5.5` standard and
  `gpt-5.4-mini` economy mappings. Deployed custom agents now receive
  high/medium/low default reasoning effort by semantic role when no explicit
  effort is present; invalid and unavailable pins fail without silent fallback.
- **Provider model conformance matrix** (#1807) — shared semantic fixtures and
  eleven-provider goldens now assert native/degraded output, targets, formats,
  field names, unsupported-key omission, unknown/blocked pins, and skill
  behavior. Normal CI stays fixture-first and cost-free; an explicit,
  no-overwrite live-smoke recorder caps each operator-authorized run at $0.25.
- **Cheap-first canonical model policy** (#1806) — 358 unique agent and
  isolated-skill artifacts are now inventoried once across 741 source/mirror
  files. Governed defaults are 77.2% economy, 18.9% standard, and 3.9%
  allowlisted premium; every premium default has a reviewed risk rationale.
  CI enforces metadata, duplicate consistency, distribution, exact-ID,
  rationale, and representative-evaluation gates.
- **Provider-aware cheap-first model-routing plan** (#1185, #1801–#1807) —
  ADR-015 now separates stable role/tier/effort intent from volatile provider
  model IDs, defines explicit native/degraded compilation semantics, and pairs
  the cross-provider audit with a staged implementation and conformance-test
  plan. Historical model-selection documents now identify unimplemented
  commands and stale assumptions.

### Fixed

- **Vault-backed release tag verification** — the release wrapper now verifies
  with the same ephemeral release-key adapter used to create the tag instead of
  falling through to the repository's intentionally separate commit-signing
  program. Signing probes and tag creation always use batch loopback pinentry
  with the vault-supplied mode-600 passphrase file, so no passphrase dialog can
  appear. The public-key verification gate likewise ignores repository-local
  private-key adapters. Operator instructions use the TPM-backed OpenBao
  AppRole handoff and injected private routing environment.
- **Native Codex custom-agent output** (#1802) — Codex deployment emits valid
  standalone `.codex/agents/*.toml` definitions with required identity and
  instruction fields plus native `model` and `model_reasoning_effort` controls,
  sourced from the refreshable model catalog.
- **Provider-aware model doctor and lint** (#1805) — doctor distinguishes
  enforceable agent policy from unsupported skill policy, counts Codex TOML
  agents, and the agent linter recognizes pinned family IDs without prescribing
  premium solely because an agent can delegate.
- **Numeric model-tier mapping** (#1185, #1805) — runtime Tier 1 maps to
  `economy`, Tier 2 to `standard`, and Tier 3 to `premium`.
- **Pinned model role classification** (#1801) — Codex, Claude Code, and Warp
  deployment transforms plus role-filtered deployment now share one classifier
  for aliases, pinned Claude-family IDs, and provider-qualified IDs. Explicit
  unknown identifiers remain unknown instead of silently collapsing into the
  coding population.

## [2026.7.13] - 2026-07-15 - "Complete provider context and release routing"

This stable release makes aggregated provider context complete across
framework, addon, and extension deployment passes, restores OpenHuman's project
bridge, finishes the provider-neutral vault migration, and refreshes onboarding
and documentation surfaces from the shipped code.

### Added

- **Existing-project regeneration guidance** — onboarding now consistently
  directs upgraded or existing projects through `aiwg regenerate`, while the
  in-agent `/aiwg-regenerate` surface remains available.
- **OpenHuman project bridge coverage** (#1785) — deployment renders the
  project-root `AGENTS.md` context bridge and verifies it in integration tests.
- **Complete rule-corpus regression coverage** (#1784) — unit and integration
  tests prove that framework, addon, and extension passes preserve one complete
  MEDIUM/LOW on-demand index.

### Changed

- **Provider-neutral vault routing** — CI secret fetch, release signing, docs,
  and migration verification use the generic `VAULT_CI_*` contract and routed
  vault variables instead of provider-specific names.
- **Pagenary publisher 2026.7.23** — documentation rendering preserves entities
  in inline markdown and the Fortemi control now renders as an icon popover.
- **OpenHuman deployment documentation** — the quickstart, CLI reference,
  template, and ADR now describe user-global kernel/rule payloads, optional
  native TOML workers, and the automatic project `AGENTS.md` bridge.

### Fixed

- **Multi-pass on-demand rule indexes** (#1784) — rule discovery resolves the
  repository root before enumerating the corpus, preventing addon or extension
  passes from truncating entries written by an earlier deploy pass.
- **OpenHuman full deployment** (#1785) — full deploys now use the provider
  template and render the complete on-demand section into `AGENTS.md`.
- **Research citation resolution** (#1787) — slugged research citations resolve
  correctly in the generated documentation graph.
- **Release tag wrapper drift** — `cut-tag.sh` uses the generic vault fetcher,
  the current fetch spec, and the release-only signing identity required by the
  project signing policy.

## [2026.7.12] - 2026-07-13 - "Cockpit recovery, VM reconnect, and OpenBao CI"

Stale-agent recovery in Cockpit — now extended to VM runtimes — a dedicated
Cockpit documentation section derived from the code, a native corpus-snapshot
command, the migration of CI secrets and release signing to OpenBao, and the
post-audit hardening of the external agent-loop LFD controls.

### Added

- **Cockpit stale-agent recovery** — Inventory and Sessions keep running
  container/Docker/**VM** instances visible even when their agent registration is
  stale, mark them as `agent unreachable`, and expose a **Reconnect** action that
  asks the Bridge to recover the agent.
- **Cockpit VM-runtime Reconnect** (#1778) — VM/QEMU/KVM instances now have a
  recovery path: the Bridge delivers the reconnect SIGHUP through the libvirt
  qemu-guest-agent channel (`virsh qemu-agent-command <domain> guest-exec
pkill -HUP -x agent-client`), the VM counterpart of the container
  `docker exec agent-reconnect` fallback.
- **Dedicated Cockpit documentation section** — `docs/cockpit/` (overview,
  installation, architecture, surfaces, sessions, bridge API, trust & security,
  recovery, development, releases) derived code-to-docs from the Bridge, web UI,
  and companion components, and wired into the docsite nav.
- **`aiwg corpus snapshot`** (#1647) — a native, deterministic corpus-snapshot
  command (full markdown / terminal summary / JSON) backed by a declarative Flow
  playbook, replacing the hand-assembled computed sections in the skill.
- **LFD external-loop control surface** — the external Ralph/agent-loop path
  carries the repaired LFD budget, plateau, exploration-quota, stall-rule,
  hypothesis, holdout-isolated, eval-harness, and VOID-runtime controls across
  CLI, runtime, schema, and CI surfaces.
- **Manual provider verification path** — adds the `ralph:manual-test` runbook
  for bounded live-provider checks against real CLIs.

### Changed

- **CI secrets and release signing moved to OpenBao** — release workflows fetch
  migrated secrets and the GPG release key from an OpenBao vault at CI time via a
  least-privilege AppRole, replacing stored Gitea secrets; the signing identity
  is unchanged for verifiers.
- **Cockpit VS Code shell consumes shell-core** (#1783) — the extension now
  imports the shared shell-core handshake instead of reimplementing it, and gains
  a Windows Credential Manager backend (PasswordVault) that can retrieve tokens
  (the previous `cmdkey` path was write-only).
- **Cockpit qemu/kvm runtime coverage** (#1782) — the header matrix, Home
  coverage banner, and reconnect gating agree on VM-family membership through a
  shared helper, so qemu/kvm instances light `vm ✓`.
- **Cockpit operator documentation** — README, serve guide, and instance-control
  ADRs updated for host-daemon launch, stale-agent states, and recovery; the
  reconnect session-survival caveat is now version-conditional (all session types
  survive on agentic-sandbox 2026.7.8+ agents).
- **Update command** — the CLI and docs now use `npm install -g aiwg@latest`
  instead of the unreliable `npm update -g aiwg` for stable-channel upgrades.
- **`aiwg doctor`** shares the `.gitignore` runtime-path check with the config
  helper so doctor and `aiwg config gitignore --fix` cannot drift.

### Fixed

- **OpenBao CI regressions** — the fetch helper's dry-run no longer requires `jq`
  (the check moved below the pure-awk dry-run branch), and keyfiles are written
  with a trailing newline so OpenSSH-consumed deploy keys are valid.
- **Windows index paths** — the artifact query engine normalizes backslash
  separators before resolving entry paths, so Windows-authored index entries
  resolve on POSIX.
- **`@$AIWG_ROOT/`-prefixed mentions** are now indexed as repo-relative paths, so
  framework skill→rule edges land in the graph index.
- **Container/VM agent recovery path** — the Bridge exposes
  `POST /api/instances/:id/reconnect`, tries executor-owned reconnect endpoints
  first, then falls back to `docker exec <container> agent-reconnect` (containers)
  or the qemu-guest-agent SIGHUP (VMs).
- **LFD resume and budget correctness** — resume restores analytics counters,
  budget-exhausted loops stay guarded, unobservable token/spend limits are
  surfaced rather than treated as zero, and completion-vs-budget stop semantics
  are explicit.
- **Ralph CLI drift** — `aiwg ralph` forwards the six documented LFD flags,
  rejects invalid values, and aligns documented defaults with runtime behavior.

## [2026.7.11] - 2026-07-06 - "Cockpit session stabilization"

This release supersedes `2026.7.10` so the stable tag includes the Cockpit
session-management fixes, docsite deploy timeout hardening, blog backfill, and
CI test-contract correction that landed after the npm tarball recovery tag.

### Added

- **2025 report blog backfill** — adds the August, September, October, and
  November 2025 AIWG report posts to the docs blog corpus.

### Fixed

- **Cockpit session startup and attach stability** — stabilizes host, Docker,
  and QEMU session startup by collapsing duplicate fallback rows, isolating PTY
  socket ownership, preserving control during row replay, bounding session-start
  waits, and starting host runtime sessions through the Bridge.
- **Docsite deploy timeout handling** — bounds docsite deploy SSH and rsync
  connection waits so failed deploy connectivity does not hang indefinitely.
- **Cockpit bridge CI contract** — updates the integration test to expect the
  host launch working directory now intentionally sent by session creation.

## [2026.7.10] - 2026-07-04 - "npm tarball recovery"

Supersedes `2026.7.9` after npmjs.org accepted package metadata and provenance
for the base `aiwg` package while its immutable tarball URL temporarily returned
404 during install checks. This reissues the same release payload with a fresh
package version and verified install target.

### Fixed

- **npmjs.org base package installability** — reissues `aiwg` with a fresh
  immutable package version after `2026.7.9` metadata initially pointed at a
  missing registry tarball object; `@aiwg/cockpit@2026.7.9` remained healthy.

## [2026.7.9] - 2026-07-04 - "Release manifest publish gate"

Supersedes `2026.7.8` after the GitHub npmjs.org publish workflow stopped in
the full test gate before publishing any npm artifacts. This release keeps the
Cockpit merged-console and issue-question workflow changes while relaxing a
stale release-manifest test that assumed the Fortemi preview announcement would
remain the newest release forever.

### Fixed

- **Release manifest regression test** — the Fortemi preview release-notes test
  now asserts that `v2026.7.1-announcement` remains listed in the release
  manifest, not that it is permanently the first entry.

## [2026.7.8] - 2026-07-04 - "Cockpit merged console and issue questions"

This release completes the current Cockpit merged-console slice and tightens the
address-issues workflow so unresolved issue questions remain findable from the
tracker label surface.

### Added

- **Cockpit merged console surfaces** — the Cockpit shell now exposes Bridge
  mission projection, unified event snapshots, telemetry, memory, missions, and
  apps/web compatibility surfaces for the merged operator-console workflow.
- **Issue question tracking label** — address-issues now creates or reuses a
  `question` label when filing unresolved questions in issue comments, then
  removes it once the question has been answered to satisfaction.

### Fixed

- **Pathless Cockpit smoke compatibility** — Cockpit smoke coverage now handles
  Fortemi discover results without filesystem paths by preserving result names
  and using a known release-flow skill path for the library clone check.

## [2026.7.7] - 2026-07-03 - "Pathless discovery package gate"

Supersedes `2026.7.6` after the first tag's npm publish workflow stopped at
the Fortemi Core prebuilt package gate. This release keeps the pathless
discovery and canonical capability index changes while aligning the release
gate with the new `show metadata` path contract.

### Fixed

- **Fortemi prebuilt package gate** — the release smoke test now validates
  pathless discover results by resolving each stable id through
  `aiwg show metadata`, then checking the indexed path from metadata.
- **npm publish follow-up guard** — the GitHub `@next` dist-tag step now waits
  for the publish and verification gates to succeed before trying to tag a
  version on npmjs.org.

## [2026.7.6] - 2026-07-03 - "Pathless discovery and canonical capability index"

This release tightens the AIWG discover/show workflow for agents: discovery
now returns stable capability identifiers instead of file paths, detailed path
metadata moves behind an explicit command, and the framework capability index
stops indexing provider/plugin mirror copies.

### Added

- **Discover metadata lookup** — `aiwg show metadata <id-or-name>` now emits
  the stable discover id, full path set, provenance, and Fortemi Core metadata
  for a discovered artifact.

### Changed

- **Pathless capability discovery** — `aiwg discover` CLI output now fronts a
  stable artifact identifier instead of filesystem paths. `aiwg show` resolves
  those identifiers first while preserving exact path lookup as a secondary,
  backward-compatible parameter.
- **Canonical capability indexing** — the framework capability graph no longer
  indexes provider/plugin mirror copies under `agentic/code/plugins`; discovery
  and Fortemi caches now index the canonical framework/addon/extension source
  set once.
- **Readable discovery text output** — `aiwg discover` now supports
  `--format json|text`, `--pretty`, and `--compact`, and renders default text
  results as numbered, multi-line blocks with explicit `show` follow-up
  commands.

## [2026.7.5] - 2026-07-03 - "Fortemi runtime dependency packaging"

Ships the Fortemi Core runtime dependency in the global npm package so the
default Fortemi-backed discovery path works immediately after install.

### Fixed

- **Fortemi Core runtime dependency** — `@fortemi/core` now ships as a runtime
  dependency, allowing global installs to run `aiwg discover` without manually
  installing `@fortemi/core` beside the CLI.
- **Production package smoke coverage** — the Fortemi prebuilt package gate now
  installs the packed tarball with development dependencies omitted and runs
  `aiwg discover "test"` from that install to catch missing runtime packages.

## [2026.7.4] - 2026-07-03 - "Fortemi discovery release alignment"

Supersedes `2026.7.3` as the artifact-aligned stable release after the first
tag push published `aiwg@2026.7.3` before `main` was rebased onto the latest
remote documentation commit. This release keeps the Fortemi capability
discovery parity fixes and restores package, tag, and `main` consistency.

### Fixed

- **Release artifact alignment** — publishes the Fortemi capability discovery
  parity fix from the current `main` lineage, including the latest Pagenary
  documentation dependency update already present on origin.

## [2026.7.3] - 2026-07-03 - "Fortemi capability discovery parity"

Restores the default AIWG capability discovery contract after the Fortemi Core
backend became the default search path. Framework skills, project-local custom
skills, and quickref-guided discover phrases now resolve through the Fortemi
static cache without requiring `--graph framework` or `--backend local`.

### Fixed

- **Framework capability discovery default** — `aiwg discover` and `aiwg show`
  now use the capability-default graph surface on the Fortemi backend, merging
  framework and project caches instead of searching only the project graph.
- **Canonical skill lookup** — bare `aiwg show skill doc-sync` and
  `aiwg show skill flow-release` resolve canonical framework source skills
  instead of returning ambiguity envelopes caused by plugin mirror copies.
- **Release-flow discoverability** — `flow-release` now declares `release flow`
  and related trigger phrases, and exact trigger matches rank above generic
  substring hits.
- **Project-local custom skill search** — project `.aiwg/skills/.../SKILL.md`
  capabilities are included in the default Fortemi discovery/show surface after
  the project graph is built and synced.

### Added

- **Real-corpus Fortemi parity tests** — the integration matrix now compares
  Fortemi default discovery against local framework discovery over the real AIWG
  corpus by ordered paths, not only idealized fixtures.
- **Project custom capability regression** — tests create a project-local custom
  skill and verify default Fortemi discovery/show can find it.
- **Quickref-guided UAT evidence** — live validation now checks curated
  quickref discover phrases across the core and framework quickref corpus.

### Follow-up

- Filed #1709 to design user/global `~/.aiwg` sidecar capability indices so
  personal custom skills can ride alongside framework and project caches without
  mutating AIWG's packaged framework index.

## [2026.7.2] - 2026-07-03 - "Fortemi Core package gate correction"

Reissues the Fortemi Core index migration preview after the `v2026.7.1`
publish workflow stopped before npm publication. The package contents were
clean, but the publish gate grepped lifecycle output and matched the prepack
log line for the generated local `.aiwg/.index/framework/` cache.

### Fixed

- **Structured `.aiwg/` package exclusion gate** — GitHub and Gitea publish
  workflows now verify `.aiwg/` exclusion from npm's structured
  `npm pack --dry-run --json` file list instead of scanning lifecycle logs.
  The integration test uses the same structured check so generated prepack
  diagnostics cannot produce a false positive.

## [2026.7.1] - 2026-07-03 - "Fortemi Core index migration preview"

Adds an opt-in Fortemi Core static-cache backend for AIWG project indexes while
preserving the existing local `.aiwg/.index` backend as the default and rollback
path. The migration preview targets the newly released
`@fortemi/core@2026.7.0` AIWG index surface without making Fortemi Core a
required runtime dependency for normal discovery/search commands.

### Added

- **Fortemi v2 export contract** — `aiwg index export --format fortemi
--schema-version v2` emits AIWG domain records with search projections, typed
  relationships, privacy locality, source-body chunks, and embedding metadata
  slots for the shared Fortemi semantic path.
- **Fortemi Core static cache preview** — `aiwg index sync --backend
fortemi-core` materializes `.aiwg/.index/fortemi-core/<graph>/` cache files
  that opt-in commands can read explicitly with `--backend fortemi-core`.
- **Valid empty-cache semantics** — a synced Fortemi Core cache with zero items
  is treated as a valid empty index: queries return empty result sets,
  discovery reports a Fortemi static-cache no-match hint, and `show` does not
  fall back to the local AIWG corpus when the backend is explicit.
- **Fortemi-backed query parity** — discovery/show, metadata query,
  fulltext/static semantic/hybrid query, dependency traversal, neighbor
  traversal, set operations, KB/research graph traversal, and `research-query`
  source selection now have no-regression parity fixtures.
- **Prebuilt framework discovery index** — npm packages now build and include
  `prebuilt/fortemi-core/framework/` through `prepack`, with a release gate that
  validates the matrix, tarball contents, manifest checksum, size ceiling, and
  packaged Fortemi Core fallback discovery. The packaged cache is a compact
  metadata/capability projection; source-body fulltext remains a local sync
  behavior.
- **Install-size budget rebased for prebuilt indices** — the package budget now
  accounts for the intentionally bundled Fortemi Core framework index that users
  previously had to build locally, while the Fortemi-specific gate still caps
  the prebuilt export.

### Changed

- **Research query command metadata** — provider command definitions now expose
  `research-query --save` with `Write` permission so command-surface metadata
  matches the CLI and skill documentation.
- **Fortemi boundary docs** — KB/memory storage routing, the Fortemi MCP storage
  backend, and local issue search now explicitly remain separate from the
  default Fortemi Core static index/search backend, with legacy local fallback
  selected through `--backend local`. Related tracker items #1551 and #1508 remain
  non-closing follow-ups for body-level embedding and the provider-neutral
  corpus-to-storage/index boundary; direct Fortemi REST import and
  hardcoded-token patterns stay out of scope.
- **Legacy rollback gate docs** — release and integration notes keep legacy
  backend removal gated on #1691 parity fixtures, valid-empty-cache behavior,
  and `--backend local` rollback evidence.
- **Legacy Fortemi storage wording** — storage docs now mark the `fortemi` MCP
  backend as persistence-only and deprecated for discovery/search routing; the
  Fortemi Core static cache is the documented search path.

### Documentation

- Added the Fortemi index export integration guide, Fortemi migration ADR,
  surface inventory, traceability matrix, completion gate audit, and release
  announcement for the preview.

## [2026.7.0] - 2026-07-01 - "MCP elicitation and native interaction routing"

Adds an MCP `ask-user` interaction tool that can emit protocol-native
elicitation requests when the client supports them, with a markdown fallback
for surfaces that do not. The provider capability matrix now records native
interactive-question support so AIWG can route human-in-the-loop prompts through
the best available UX per provider.

### Added

- **MCP `ask-user` tool** — emits MCP elicitation requests with structured
  schema support and falls back to markdown prompts when elicitation is
  unavailable.
- **Elicitation helper coverage** — unit tests cover protocol-native
  elicitation, markdown fallback behavior, and response normalization.
- **Native UX capability metadata** — provider capability data now advertises
  interactive-question support, with coverage for the native UX interaction
  mapping.

### Changed

- **Codex interaction guidance** — documents the `request_user_input`
  interactive-question mechanism and mode gating so AIWG routing can prefer the
  provider-native path when available.
- **Cockpit console topology ADR** — accepts the merged console topology
  direction for Cockpit session UX.

### Documentation

- Published the June 2026 AIWG progress report and updated the docs manifests.

## [2026.6.13] - 2026-06-30 - "Tiered rules — leaner startup context"

Lands enforcement-tiered rule deployment: rules now declare a canonical
enforcement level, and only CRITICAL/HIGH rules are inlined into each provider's
always-on context while MEDIUM/LOW rules become on-demand (reachable via
`aiwg show rule` and a generated `RULES-ONDEMAND.md` index). Combined with
compression of the largest always-on rule bodies, a full `aiwg use all` Claude
startup drops from ~193K to ~110K tokens — comfortably under the 120K working-
headroom target on the standard Sonnet window. Also extends the Cockpit session
workspace with a read-only observe terminal and persistent instance/session
navigation, and hardens executor enrollment.

### Added

- **Enforcement-tiered rule deployment (#1673)** — every rule now carries a
  canonical `enforcement:` frontmatter level (CRITICAL/HIGH/MEDIUM/LOW). Deploy
  inlines only the always-on CRITICAL/HIGH tier into each provider's rule
  directory; MEDIUM/LOW rules stay on-demand. A CI guard keeps the tiering
  honest. See `.aiwg/architecture/adr-rule-deployment-context-budget.md`.
- **`RULES-ONDEMAND.md` across all providers (#1675)** — the on-demand rule
  index (the MEDIUM/LOW tier, each fetchable via `aiwg show rule <name>`) now
  ships from every provider, not just Claude. File-based providers (codex,
  factory, cursor, copilot, opencode, windsurf, openclaw) write
  `RULES-ONDEMAND.md` into their rule directory; aggregated providers note the
  tier in their bridge file — warp in `WARP.md`, hermes/openhuman in `AGENTS.md`
  (via a `{{ON_DEMAND_RULES}}` template token).
- **Claude startup-context budget in `aiwg doctor` (#1672)** — doctor reports
  the aggregate context Claude Code inlines at session start versus the standard
  Sonnet window with an OK/WARN/OVER verdict. `npm run lint:claude-context --
--startup [--strict]` enforces the budget in CI.
- **Cockpit read-only observe terminal** — observe a running session's terminal
  output read-only, with auto-observe when a session is selected.
- **Cockpit persistent instances + sessions navigation (#1670)** — a persistent
  instances/sessions nav for the session workspace, refreshed on an interval.

### Changed

- **Compressed the largest always-on rule bodies (#1674)** — `anti-laziness`,
  `skill-discovery`, `subagent-scoping`, `rlm-context-management`,
  `cli-secondary`, `citation-policy`, `auto-compact-continue`,
  `provenance-tracking`, `failure-mitigation`, and others were trimmed of
  non-normative illustration (research-quote blocks, metrics dashboards,
  integration YAML, prompt-reinforcement galleries, ASCII diagrams) while
  preserving every FORBIDDEN/REQUIRED directive, rule statement, and enforcement
  level. Component `RULES-INDEX.md` summaries were tightened to one line.
  Detailed material remains reachable via `aiwg show rule`.

### Fixed

- **Protect `RULES-ONDEMAND.md` in rule-dir cleanup (#1675)** — the generated
  on-demand index is now guarded from pruning, symmetric with `RULES-INDEX.md`.
- **Cockpit executor enrollment hardening (#1669, #1670, #1671)** — the executor
  binds to `0.0.0.0` in `cockpit-up` so Docker agents can enroll; the vsock CID
  registry auto-heals before executor start (agentic-sandbox #595); longer
  session-ready wait with all-tier executor wiring; interactive attach retries
  through the PTY-readiness window; the attach URL is built from the instance id
  rather than the resolved agent name.
- **Cockpit session-list robustness** — session lists are de-duplicated by id
  (executor double-registration), ws error/close handling is de-duplicated and a
  keyframe is requested on re-attach, unique instance names per launch avoid
  docker/VM agent-id collisions, and stale stopped-Docker rows are destroyable.

### Documentation

- Reconciled `docs/how-it-works.md` rule-loading sections with the tiered model:
  always-loaded = CRITICAL/HIGH (inlined); on-demand = MEDIUM/LOW (indexed in
  `RULES-ONDEMAND.md`, fetched via `aiwg show rule <name>`).

## [2026.6.12] - 2026-06-28 - "Cockpit VM sessions over vsock"

Validates the Cockpit live VM session path end to end against the
agentic-sandbox vsock transport line, adds a launcher that brings the executor
and Cockpit up together, hardens stale-instance handling, and fixes two
artifact-index edge cases.

### Added

- **`cockpit-up` launcher (#1657)** — `npm run cockpit:up` (and
  `apps/cockpit/scripts/cockpit-up.sh`) ensures both halves of the stack are
  running: it health-checks the agentic-sandbox executor, starts the latest
  sandbox via its `management/dev.sh` if it is down, then brings up the Cockpit
  Bridge and web UI. `--rebuild` forces a fresh web build.
- **`acquire → induct-media` handoff contract (media-curator, research)** — the
  media-curator acquisition flow now emits an explicit, validated handoff to the
  research `induct-media` step so acquired media flows into the research corpus
  without a manual bridge.

### Fixed

- **Cockpit live VM sessions validated over vsock (#561, #1659)** — re-ran the
  Cockpit live matrix against the agentic-sandbox vsock transport line
  (`v2026.6.31`–`v2026.6.34`). The VM target now provisions, enrolls over vsock,
  reaches boot-ready, runs the provider workload, and tears down cleanly — the
  path that previously hung at `bootstrap-pending`. Local evidence output:
  `.aiwg/testing/outputs/cockpit-vm-vsock-2026-06-27.md/.json`.
- **Cockpit treats a stale destroy 404 as already-gone (#1660)** — destroying an
  instance the executor has already reaped no longer surfaces a raw 404; the
  Bridge maps it to an `already_gone` result and refreshes inventory.
- **Artifact index: prefer canonical agents over persona mirrors** — index
  builds now resolve the canonical agent definition rather than a persona mirror
  when both exist, preventing duplicate/incorrect agent records.
- **Artifact index: handle missing graphs in `index build` all-graph mode** — a
  missing graph no longer aborts an all-graph index build.

### Documentation

- Refreshed the Cockpit README agentic-sandbox compatibility notes to record the
  `v2026.6.34` container and VM matrix re-validation.
- Added explicit `aiwg discover` triggers to the media-curator
  `transcribe-media` skill.
- Refreshed the deployed-agent count in `AGENTS.md` to 198.

## [2026.6.11] - 2026-06-23 - "Tiered provider-context bridge"

Shrinks default agent startup context with a tiered provider-context model,
validates the Cockpit live-VM Bridge path end to end, and adds a docsite
Docs Map.

### Added

- **Tiered provider-context bridge (#1651, #1652)** - Generated provider
  bridges (`AGENTS.md` and its provider twins) now render deployed
  capabilities as a Tier 2 quickref capability map instead of a long-form
  deployed-artifact index. Default agent startup context stays small - 93%
  smaller on a 1,000-artifact fixture (106 KiB to 7.4 KiB) - while full Tier 3
  bodies remain reachable through `aiwg discover` / `aiwg show`. A new bridge
  size guard (`tools/lint/context-size-guard.mjs`, `npm run lint:context-sizes`)
  enforces an 8 KiB ceiling on the always-loaded bridge. See
  `docs/context-tier-model.md` and `docs/context-tier-pilot-report.md`.

### Fixed

- **Cockpit live VM matrix provisions through the Bridge (#1658)** - The
  Cockpit live UAT matrix had been posting VM provision requests straight to
  the executor, bypassing the Bridge's SSH-key injection for qemu launches, so
  the VM target failed with "No SSH public key found". Provisioning now routes
  through the Bridge, validating the agentic-sandbox v2 `ssh_key` passthrough
  end to end against a current executor.

### Changed

- **Cockpit Bridge development** - OS-keychain token handshake in shell-core,
  a live host/container/vm UAT matrix, mock-executor A2A parity, and a more
  resilient web UI. (`apps/cockpit` is excluded from the published npm package.)
- **Docsite Docs Map** - Override styling for the pagenary-rendered Docs Map
  (SVG sizing and on-hover node labels).

## [2026.6.10] - 2026-06-22 - "Docsite-clean media research release"

Recovery cut for the `2026.6.9` release line. The `2026.6.9` package reached
the Gitea npm registry before the release tag was corrected, so this patch
release republishes the media/research feature set from the corrected commit
with strict docsite links fixed.

### Fixed

- **Docsite strict-link build is green again** - Agent-loop and LLM Wiki docs
  now use repository URLs for source-tree-only references instead of generated
  docsite-relative links that do not exist in `docs/`.
- **Release tag now points at the corrected source** - `v2026.6.10` includes the
  type-flexible Media Curator work, Research Complete media REF support, and the
  docsite-link repair in one signed release commit.

### Upgrade notes

- **Prefer `2026.6.10` over `2026.6.9`.** The feature surface is the same, but
  `2026.6.10` includes the docsite-link repair in the published package.

## [2026.6.9] - 2026-06-22 - "Type-flexible media curation + research media REF support"

Feature cut for media collections that are not purely music libraries. Media
Curator now starts unknown and mixed collections with an assess-and-plan path,
and Research Complete can induct time-based media into REF artifacts with
timestamp citations.

### Added

- **Type-flexible media routing** - Media Curator documents a generic
  assess-and-plan entry point for arbitrary or mixed media collections before
  selecting discography, acquisition, transcript, tagging, export, or research
  handoff paths.
- **Research media induction** - Research Complete adds an `induct-media` skill
  and `reference-media.md` template for talks, lectures, podcasts, interviews,
  videos, and other time-based sources.
- **Timestamp citation contract** - Citation sidecars, citation guard guidance,
  and source-type metadata now cover media REF artifacts, transcript segment
  hashes, and exact timestamped quotes.
- **Media-curator to research handoff docs** - The integration guide now
  covers acquisition, transcript sidecars, storage policy, and downstream REF
  outputs for time-based media.

### Changed

- **Media Curator docs are no longer music-first only** - Framework overview,
  quickref, and curate skill guidance make music/discography handling a selected
  route rather than the default for every media request.
- **Research source types include audio/video/media** - Source taxonomy and
  tests now recognize time-based media with transcript-aware citation metadata.
- **Doc-sync includes skills and agents as code** - The release doc-sync audit
  treats `agentic/code/**` and repository Markdown as the code-to-doc source of
  truth, then republishes generated component docs.

### Fixed

- **Provider-specific generated guidance is not a substitute for source sync** -
  Filed the Devin/Windsurf provider-copying follow-up as issue #1650 instead
  of manually syncing quickrefs.

### Upgrade notes

- **No action required.** Existing media-curator and research workflows continue
  to work. New `/curate`, `/transcribe-media`, and `/induct-media` guidance is
  available after redeploying the relevant frameworks.

## [2026.6.8] - 2026-06-21 — "@aiwg/cockpit npm README polish"

Maintenance cut to refresh the `@aiwg/cockpit` npm package page after the
trusted-publishing path was validated.

### Changed

- **Cockpit README now matches the npm-facing AIWG style** — the package README
  opens with a centered product block, npm/source badges, quick install commands,
  clear "what it is / what it is not" positioning, troubleshooting, and an
  operator-focused feature summary before the existing architecture and
  validation details.
- **Install guidance points at the supported AIWG path first** — `aiwg use
cockpit` is documented as the recommended install because it keeps
  `@aiwg/cockpit` outside the base footprint while version-locking it to the base
  `aiwg` CLI. Direct `npm i -g @aiwg/cockpit` remains documented for package
  testing.

### Upgrade notes

- **No action required.** Documentation/package-page release; no CLI behavior
  changes.

## [2026.6.7] - 2026-06-21 — "@aiwg/cockpit provenance metadata"

Maintenance cut to validate the new `@aiwg/cockpit` npm trusted-publishing leg
after npm rejected 2026.6.6 with a provenance repository mismatch.

### Fixed

- **`@aiwg/cockpit` declares repository metadata for npm provenance** — the
  package now publishes with `repository.url: https://github.com/jmagly/aiwg`
  and `repository.directory: apps/cockpit`, matching the GitHub Actions source
  identity in the Sigstore provenance bundle while still pointing consumers at
  the subpackage location.
- **Cockpit publishability guard covers provenance metadata** — the
  `cockpit-base-footprint` smoke test now asserts the scoped package's
  repository metadata, so the next missing/empty `repository.url` fails before
  the release tag is pushed.
- **Cockpit lockfile root version is back in lockstep** — the cockpit lockfile
  root metadata now matches the release version.

### Upgrade notes

- **No action required.** Release-pipeline/package-metadata validation cut; no
  CLI behavior changes.

## [2026.6.6] - 2026-06-21 — "Release-pipeline hardening, cont."

Follow-on hardening surfaced while validating 2026.6.5's GitHub-mirror fix.

### Fixed

- **GitHub mirror tag-push is idempotent** — `github-mirror.yml` now tolerates
  an already-existing tag on the mirror (matching the main-push guard), so a
  workflow re-run — or a manual push that races the workflow — proceeds to
  GitHub Release creation instead of failing on "tag already exists."
- **Docsite strict-link build** — the v2026.6.4 and v2026.6.5 announcements
  linked the CHANGELOG via a relative path that resolved outside the docs tree
  and failed the docsite's strict-link check. They now use the absolute GitHub
  URL like every prior announcement.

### Changed

- **Release runbook** — `CLAUDE.md` / `AIWG.md` step 8 no longer instructs a
  manual `git push github`: the Gitea tag push (step 7) triggers the mirror
  workflow, which pushes `main` + the tag to GitHub and creates the Release
  itself. The manual push raced that and is now documented as not-to-do.

### Upgrade notes

- **No action required.** Tooling/release-process release; no CLI changes.

## [2026.6.5] - 2026-06-21 — "Release-pipeline hardening"

A pipeline-fix cut. Two gaps surfaced while cutting 2026.6.4 are closed so
releases publish cleanly and the GitHub mirror actually creates Release pages.

### Fixed

- **`cut-tag.sh` now gates `package-lock.json` version lockstep** (new pre-tag
  check 5/12). The 2026.6.4 prep bumped `package.json`, `marketplace.json`, and
  `apps/cockpit` but not the lockfile, so CI's `check:versions` / `npm ci`
  failed _after_ the tag was pushed and the npm publish never ran. The wrapper
  now catches a stale lockfile before tagging.
- **GitHub mirror creates Release pages again** — `github-mirror.yml` checked
  `secrets.GH_TOKEN`, but the configured Gitea Actions secret is
  `GH_ACCESS_TOKEN`. The name mismatch made the mirror silently skip GitHub
  Release creation (while reporting success) for v2026.6.2, v2026.6.3, and
  v2026.6.4. It now reads `GH_ACCESS_TOKEN`, so stable tags get their GitHub
  Release automatically.

### Upgrade notes

- **No action required.** Maintenance release; no API or CLI surface changes.

## [2026.6.4] - 2026-06-21 — "Project-local deploy parity + safer `aiwg remove`"

A correctness cut. Project-local extension/addon bundles now deploy to **every**
provider the same way they always did for Claude, `aiwg remove` fails cleanly
instead of crashing, and the kernel-skill prune can no longer wipe your skills
directory when it can't find the AIWG root. Plus the npm-publish pipeline is
hardened so a single failing step no longer strands the `@next` channel.

### Why this matters to users

| What changed                                                          | What it gives you                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Project-local bundles deploy to Factory & Codex**                   | A `.aiwg/extensions/<id>/` bundle with `agents/` or `rules/` now lands in `.factory/droids` + `.factory/rules` and `.codex/agents` + `.codex/rules`, not just `.claude/`. Previously Factory and Codex silently deployed 0 agents and 0 rules from project-local bundles. (#124)              |
| **`AIWG_ROOT` is no longer required for project-local agent bundles** | Deploying an agent-shadowing bundle without `AIWG_ROOT` set no longer empties your provider's kernel skill directory (e.g. `.claude/skills/`). The CLI injects the root automatically, and the prune now skips rather than deleting everything when the root can't be resolved. (#123)        |
| **`aiwg remove` fails cleanly**                                       | `aiwg remove all --provider X` and `aiwg remove <unknown-id>` no longer crash with a `path argument must be of type string` TypeError. Unknown flags on the upstream path are rejected with a clear message (exit 2); an unknown id reports `Plugin '<id>' is not installed` (exit 1). (#118) |
| **`@next` channel can't be stranded by one bad step**                 | The npm-publish workflow advances `@next` even when an earlier publish step fails, so a partial failure no longer leaves the prerelease channel behind.                                                                                                                                       |

### Fixed

- **Project-local bundles deploy on Factory and Codex (#124)** — `factory.mjs` and `codex.mjs` gained the same `isAddonSource` short-circuit `claude.mjs` already had, so bundle `agents/`/`rules/` deploy to the provider's paths instead of being skipped.
- **Kernel-skill prune is null-safe (#123)** — `computeAllKernelNames` now returns `null` (and validates a stale `AIWG_ROOT`) when no `agentic/code/{frameworks,addons}` tree is locatable, and `pruneStaleAiwgSkills` skips on `null` rather than treating an empty set as "delete every AIWG skill." The `use` CLI also injects `AIWG_ROOT` into the project-local deploy subprocess. `hermes.mjs` guards the null before spreading.
- **`aiwg remove` no longer crashes (#118)** — the plugin-uninstaller CLI constructed the uninstaller with an options object where an `aiwgRoot` string was expected (the source of the TypeError), never forwarded its options to `uninstall()`, and read non-existent result fields. It now uses `createUninstaller()`, forwards `{ force, dryRun, keepProjects }`, reports from `result.errors`/`result.stats`, and rejects unknown flags before doing any work.

### Changed

- **npm-publish hardening (CI)** — advance `@next` even when an earlier publish step fails; publish `@aiwg/cockpit` from `./apps/cockpit` rather than `npm --prefix`; scope the Gitea publish workflow to the Gitea npm registry only.

### Docs

- **Versioning runbook** — added package-ownership + npm-registry runbook to `docs/contributing/versioning.md`.
- **`aiwg remove` reference** — clarified that `--provider`/`--keep-registry` apply only to the project-local revert path, that the upstream uninstaller rejects unknown flags (exit 2), and that an unknown id reports a clean "not installed" error.

### Upgrade notes

- **No action required.** If you previously set `AIWG_ROOT` solely to protect your kernel skills directory when deploying project-local agent bundles, that workaround is no longer necessary (it remains honored if set).

## [2026.6.3] - 2026-06-20 — "Cockpit groundwork → usable operator surface (real-executor proof)"

June's closing cut turns the AIWG Cockpit from beta substrate into a control
plane an operator can actually drive against a **real** agentic-sandbox. The
running board is derived from real A2A tasks, starting a session is a single
explicit picker, the attach view renders a true terminal, and the whole stack
comes up with one command. None of this changes the base `npm i -g aiwg`
footprint — Cockpit remains the opt-in `@aiwg/cockpit` package.

### Why this matters to users

| What changed                                  | What it gives you                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Cockpit is usable against real executors**  | The running board derives from real A2A tasks (#1639); Home stays usable against a real v2 executor and degrades the running/approvals panes instead of collapsing to "No stack connected" (#1638). The Bridge defaults off the executor port range and refuses reserved-port collisions.                                                                                                                  |
| **Starting a session is one explicit picker** | A session-start modal (#1640, #1641) is the single home for both the dashboard verb and the Sessions tab: pick instance · runtime · loadout · backend · posture, confirm, attach. It surfaces the **full** loadout catalog via a new Bridge `/api/loadouts` passthrough, guards against silently replacing an attached session, and shows failures inline — no more param-less start that read as a no-op. |
| **The attach view is a real terminal**        | The Sessions pane renders the PTY through xterm.js, so ANSI/VT/tmux redraws are interpreted, not dumped as raw escape bytes.                                                                                                                                                                                                                                                                               |
| **One command brings up the whole stack**     | A canonical one-command dev bring-up harness replaces the ad-hoc `/tmp` rigs, with documented test stages and a contract guard that pins the mock's admin surface to the real v2 divergence.                                                                                                                                                                                                               |
| **Capability injection + lookup are correct** | Picking a skill injects its plain name (discover-first resolves it), not a `/`-prefixed pseudo-command (#1642); `/api/show` resolves by the discovered path so same-named artifacts (e.g. two `aiwg-steward`) no longer 502 — ambiguity is a 4xx now (#1643).                                                                                                                                              |

### Added

- **Cockpit running board from real A2A tasks (#1639, running half)** — the board is derived from the executor's real task surface, not a mock.
- **Session-start picker modal (#1640, #1641)** — instance/runtime/loadout/backend/posture, the single home for both start paths; clobber guard + inline errors.
- **Bridge `/api/loadouts` passthrough (#1641)** — proxies the executor loadout catalog (`/api/v1/loadouts`, v2 `/loadouts`), normalized to `{id,label,description,runtimes}`, so the picker offers the full set rather than echoing the instance's own loadout.
- **One-command dev bring-up harness** — replaces the `/tmp` rigs; plus a dev-stage full-system e2e harness with documented test stages and a mock↔real contract guard.

### Changed

- **Running vs Sessions made legible (#1644)** — each panel opens with a one-line purpose statement (Running = fleet overview board; Sessions = attached workspace) and names the relationship.
- **Release pattern + config-defaults gate formalized** for `@aiwg/cockpit` (sane tested defaults, packaging discipline).

### Fixed

- **Cockpit attach renders via xterm.js**, not raw bytes — escape sequences are interpreted (colors, tmux redraws, titles, bracketed paste).
- **Cockpit Home degrades gracefully** against real v2 executors instead of collapsing to "No stack connected" (#1638); running/approvals panes degrade independently.
- **Bridge port hygiene** — defaults off the executor port range and refuses reserved-port collisions.
- **Capability injection** uses the plain skill name, not a `/` prefix (#1642).
- **`/api/show` resolves by discovered path**; ambiguous same-named artifacts return a 4xx with disambiguation text instead of a 502 (#1643, bridge half — the persona-vs-agent indexing dedup is tracked separately).
- **Deploy-adjacent tests hardened** against `/tmp` and untracked scratch.

### Docs

- **ADR: Cockpit chat-style agent view + output-parsing model (#1645)** — a per-session Terminal↔Chat toggle over the existing observer-default attach, a normalized `ChatEvent` contract, structured-stream-preferred / PTY-parser-fallback sourcing, first-in-scope Claude Code.
- **LFD control-patterns research spike (#1585)** captured under research-planning.
- **Docsite on Pagenary 6.13** — upgraded `@pagenary/publisher` to the self-minifying 6.13 line (roctinam/pagenary#14); dropped the redundant `terser` devDependency; fixed 3 broken doc links so the strict-link validation build passes.
- **Docs Map enabled on docs.aiwg.io** — Pagenary's concept-derived relationship graph (444 nodes / 1,683 edges) is now a navigable view (#33).
- **Refreshed docs.aiwg.io welcome copy** — accurate counts: 200+ agents, 8 frameworks, 29 addons, 11 platforms.

### Upgrade notes

- **No action required.** Cockpit is the opt-in `@aiwg/cockpit` package; the base CLI footprint is unchanged.

## [2026.6.2] - 2026-06-18 — "Cockpit live-proof hardening"

This patch release tightens the AIWG Cockpit live UAT gate so release evidence
must prove a real agentic framework can start inside an agentic-sandbox session
and use AIWG discovery from there.

### Changed

- **Cockpit live matrix proof is stricter.** Provider workloads now must emit
  both `AIWG_COCKPIT_LIVE_OK` and an expected AIWG discovery result
  (`issue-audit` by default). The default prompt asks the running provider to
  use AIWG discovery to choose the capability for auditing open issue state and
  release blockers.
- **Codex live workload command updated.** Cockpit now invokes Codex with
  `codex exec -s read-only`, matching the currently supported Codex CLI syntax.
- **Docs synced from code.** Ran `docs:collect` to publish the current
  code-to-docs component corpus and generated docs manifest.

### Fixed

- Cockpit live reports now record the discovery expectation and fail when the
  provider only proves shell plumbing instead of real AIWG discovery.

### Upgrade notes

- No migration is required.
- The 2026-06-18 host proof passed with Codex in a managed agentic-sandbox
  `tmux` session. Claude launched in the same session but required login, so
  Claude auth-state injection remains a separate follow-up.

## [2026.6.1] - 2026-06-15 — "AIWG Cockpit groundwork (beta), leaner agents & doc accuracy"

A consolidation release on top of 2026.6.0. The headline is the **AIWG Cockpit** — a UX-first control plane over an AIWG install and multi-stack agentic sessions — landing as **beta groundwork**: the registry-bound core, instance-control bridge, Tauri + VS Code shells, local control-surface auth, and the UI contribution model are all in place, with the full operator UX arriving in a later release. Alongside it: the bulk **declarative-Flow migration** and the **cross-stack Mission conductor** are now complete, a fleet-wide **agent-definition debloat** brings every agent under the 16 KB dispatch ceiling, and a **documentation-accuracy pass** reconciles every skill/agent count against source.

### Why this matters to users

| What changed                                                    | What it gives you                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AIWG Cockpit — beta groundwork**                              | The foundation of a UX-first control plane is in place behind an opt-in `@aiwg/cockpit` package: a data-driven core bound to the extension/discover/index registry, instance control over the agentic-sandbox interface, parallel **Tauri desktop + VS Code** shells over one shared core, a declarative **UI contribution model** (screens/actions/workflows/hooks), local control-surface auth (`127.0.0.1` + per-launch token + OS-keychain), and live capability/index refresh without restart. The full operator UX is still in construction (epic #1588) — this release ships the substrate, not the finished surface. |
| **Declarative Flows + cross-stack Missions are complete**       | The bulk `flow-*` → `flow.aiwg.io/v1` migration (#1539) and the cross-stack **Mission conductor** with per-stack executor adapters (#1546) — previewed in 2026.6.0 — are now fully landed. One Mission conductor fans heterogeneous workers across stacks over the `runtime:<name>` convention.                                                                                                                                                                                                                                                                                                                              |
| **Leaner agents — every definition under the dispatch ceiling** | A repo-wide debloat (#1587, #1600) externalizes worked examples and restated rule boilerplate out of agent definitions and adds a hard 16 KB size ceiling enforced by `aiwg doctor`. Oversized definitions were silently failing subagent dispatch with `Prompt is too long` at 0 tokens; every shipped agent is now under the ceiling.                                                                                                                                                                                                                                                                                      |
| **Docs match the code**                                         | A `doc-sync code-to-docs` pass reconciled every skill/agent count across the docs against on-disk source — kernel skills 16/19→**20**, addons 27/28→**29**, per-framework skill/agent counts corrected (research 20→39, security-engineering 7→27, sdlc agents 90/220→93), and three doc-to-doc contradictions resolved.                                                                                                                                                                                                                                                                                                     |
| **Safer context-file regeneration**                             | `aiwg regenerate` now additively installs the `@AIWG.md` hook into operator-owned provider files without clobbering them (#1597, #1579), and `aiwg doctor` flags drift on non-managed twin files.                                                                                                                                                                                                                                                                                                                                                                                                                            |

### Added

- **AIWG Cockpit (beta groundwork) — epic #1588.** Opt-in `@aiwg/cockpit` umbrella package with a base-footprint CI guard (#1593); registry/discover/index-bound data-driven core + Explore (#1592); instance control bound to the agentic-sandbox A2A interface; live session view + running-agents board; local control-surface auth — `127.0.0.1` + Origin + CSRF + per-launch token + OS-keychain handshake (#1595); declarative UI contribution model — screens/actions/workflows/event-hooks (#1591); multi-stack management + approval inbox; parallel **Tauri desktop + VS Code** shells over one registry-bound core (#1594); React + Vite web app; user asset library (clone/import to disk, AIWG sources never overwritten); guided first-run onboarding; rendered-DOM a11y suite + CI integration; Iteration-1 risk-gate PoCs closing the ABM gate (#1590). Full intake→elaboration SDLC track authored under `.aiwg/` (`cockpit-*` / `UC-COCKPIT-*` / `adr-cockpit-*`). Construction continues in a later release.
- **Cross-stack Mission conductor** with per-stack executor adapters (#1546) — completes the Missions surface previewed in 2026.6.0.
- **`release-publication-verify` skill (#1599)** — post-tag release-proof verifier that confirms a tag actually published (npm dist-tag, Gitea/GitHub release artifacts).
- **`aiwg-steward` "Built With AIWG" badge (#1596)** — steward can add a discreet attribution badge to a project README on request.
- **Agent-definition 16 KB size ceiling** enforced by `aiwg doctor` (#1587), with a locked regression test.

### Changed

- **Declarative-Flow migration completed.** The remaining `flow-*` skills are now `flow.aiwg.io/v1` Flows (#1539), discoverable via `aiwg discover` and runnable as orchestration.
- **Fleet-wide agent debloat (#1587, #1600).** Worked examples and restated protocol boilerplate moved out of agent definitions into the discoverable example catalog; `aiwg-steward` reconciled across its dual sources; `rlm-agent` and several SDLC/forensics/marketing/media-curator agents trimmed under the ceiling. Few-shot coverage is preserved via the catalog (anchor-inline + referenced examples).
- **Documentation accuracy.** Skill/agent counts reconciled to source across `cli-reference.md`, `discovery-and-kernel-skills.md`, `architecture-overview.md`, `skills-budget-guide.md`, `how-it-works.md`, the kernel quickrefs, and `CLAUDE.md`/`AIWG.md`. Hermes top-level kernel documented as the global 20-skill set (was a stale "~9"). Release announcements and dated blog posts left as immutable historical records.
- **`package-all-plugins`** scoped to plugin packaging so native-release discovery routes correctly (#1598).
- **Docs site.** Landing + overview reflect all 11 providers (#12997af0); README gains an AIWG hero masthead + badges section; 2026.6.0 blog roundup + "where things are" retrospective ported into the docbase with provenance disclosure.

### Fixed

- **`aiwg regenerate`** additively installs the `@AIWG.md` hook into operator-owned provider files instead of overwriting them (#1597, #1579); a loud warning + `aiwg doctor` drift check covers non-managed twin files (#1579).
- **`aiwg use`** deploys kernel self-maintenance skills as bootstrap slash commands on Claude/Cursor (193547fc); `aiwg-steward` orchestration/loop routing restored inline (#1600).
- **Cockpit:** actions inject into agentic sessions rather than running the Bridge CLI; the React bundle no longer gets trapped in an HTML comment (Vite `</head>` gotcha).
- **Docsite deploy:** corrected the `~` home-path resolver against the remote `$HOME`.
- **OpenCode:** `--help` assertion covers stdout + stderr (opencode 1.17.x routes help to stderr).
- **Repo hygiene:** removed accidentally-committed `WARP.md` backup files.

### Upgrade notes

- **No action required.** All changes are additive or self-healing on the next `aiwg refresh` / `aiwg use`.
- **AIWG Cockpit is beta groundwork** — the opt-in `@aiwg/cockpit` package is not installed by `npm i -g aiwg`; the base CLI footprint is unchanged. The control-plane UX is still in construction (#1588); install it only to follow along with the foundation.

## [2026.6.0] - 2026-06-12 — "OpenHuman provider #11, declarative Flows & cross-stack Missions, research-corpus intelligence"

The June line opens with the biggest surface-area expansion in a while: AIWG inducts **OpenHuman (tinyhumansai)** as deployment provider #11, lands a **declarative YAML Flow** layer with **cross-stack Missions**, and turns the research framework into a genuine corpus-intelligence toolkit (semantic search, citation-graph densification, integrity scanning, vision extraction). Alongside the headline work is a broad round of cross-provider hardening (Cursor, OpenClaw, Warp, Codex, OpenCode) and a discovery layer that now reliably matches full natural-language questions.

### Why this matters to users

| What changed                                       | What it gives you                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OpenHuman is a first-class provider**            | `aiwg use <framework> --provider openhuman` deploys AIWG to [tinyhumansai/openhuman](https://github.com/tinyhumansai/openhuman) — an OSS personal-AI runtime. Kernel skills install **globally** to `~/.openhuman/skills/` (ungated user scope, the same root OpenHuman's own installer writes to), personas to the workspace `.agents/agents/` for the coding hosts OpenHuman drives, and commands/rules aggregate into an `AGENTS.md` bridge. Verified live: OpenHuman's agent harness scans the deployed `SKILL.md` bundles and event-bus-wires the triggered ones. |
| **Releases and CLI run on declarative Flows**      | `flow-release` (and `flow-architecture-evolution`) are now YAML Flows (`flow.aiwg.io/v1`) with an executor fan-out contract — discoverable directly via `aiwg discover`, runnable as orchestration with intra-step multi-agent panels + synthesis. The release gate sequence lives in `.aiwg/release.config`, so the skill body is portable across CalVer/SemVer projects.                                                                                                                                                                                             |
| **Cross-stack Missions**                           | One Mission conductor fans heterogeneous workers across stacks (e.g. a Claude session dispatching Codex subagents) over the `runtime:<name>` executor convention. `/aiwg-mission` ships AIWG-owned on Codex with no plugin dependency.                                                                                                                                                                                                                                                                                                                                 |
| **Research corpus became searchable + auditable**  | `aiwg index query --semantic` / `--fulltext` (BM25), `aiwg corpus integrity-scan` / `sidecar-lint` / `citation-backfill` / `extract-crossrefs`, provider-neutral scanned-page vision extraction, profile-graph edges + embedding similarity, and a by-source-type registry.                                                                                                                                                                                                                                                                                            |
| **Discovery matches how you actually ask**         | Full natural-language questions ("help me choose the right AIWG framework") now normalize to keyword phrases and match; single-content-token queries no longer dead-end; `discover` is the exclusive agentic-capability surface and induces discover-first on new directives, not just on decline.                                                                                                                                                                                                                                                                     |
| **Public-facing output points at the public repo** | The `aiwg use` version stamp, `aiwg diagnose` bug link, and the entrypoint packaging-bug message now read `github.com/jmagly/aiwg`, sourced from `package.json` (single source of truth) rather than the internal build origin.                                                                                                                                                                                                                                                                                                                                        |

### Added

- **OpenHuman provider induction (#11) — epic #1552.** Platform-enum wiring + `platform-paths.ts` + `PROVIDER_PATHS` (#1555); capability-matrix block + multi-platform doc tables (#1556); legacy deploy provider module (`tools/agents/providers/openhuman.mjs`) completing Tier-1 end-to-end; `aiwg regenerate` + `AGENTS.md` discover-first template (#1557); integration quickstart (#1558). Tier-2 native-harness TOML emission is tracked as opt-in future work (#1559).
- **Declarative YAML Flows.** `flow-release` converted to a `flow.aiwg.io/v1` Flow + wrapper skill (#1539); `workflow.aiwg.io/v1` docs classified as discoverable type `flow` and surfaced in default `aiwg discover` (#1540); wire-compatible Flow aliases (#1536); agentic fan-out step schema + ADR for intra-step multi-agent panel + synthesis (#1547); executor fan-out contract proven on `flow-architecture-evolution` (#1547); inventory/targets made optional for non-iterating Flows.
- **Cross-stack Missions.** Cross-stack dispatch proven on the `runtime:<name>` convention (#1546); AIWG-owned `/aiwg-mission` orchestration command shipped on Codex with no plugin dependency (#1544); steward orchestration/loop routing surface (#1538); external/orchestration loop routing aligned with provider `/workflow` (#1537, #1538).
- **Research corpus intelligence.** Semantic search — embed / `query --semantic` / `similar` / `dedup-report` (#1493); `--fulltext` BM25 lexical body search (#1494); cross-project by-project + project-impact index views (#1495); provider-neutral scanned-page vision extraction (#1507); profile graph edges + embedding similarity (#1501); per-type induction depth audit + frontmatter backfill (#1504); extensible source-type registry + by-source-type view (#1509); corpus integrity / submission-risk scan (#1506); citation-graph densification — `extract-crossrefs` + `citation-backfill` (#1505); sidecar lint & metadata repair (#1503).
- **Fortemi index export.** `aiwg index export --format fortemi --graph project --out <file>` emits a browser-consumable, schema-validated project index for Fortemi React integrations. See `docs/integrations/fortemi-index-export.md`.
- **Security-engineering.** `cargo-supply-chain-audit` skill + discovery routing (#1479).
- **OpenClaw.** AIWG Steward identity injected into `SOUL.md`.

### Changed

- **User-facing CLI URLs are config-driven from `package.json`.** `getVersionInfo()` now exposes `repoUrl` / `homepage` / `issuesUrl`; the version stamp, diagnose bug link, and entrypoint message read from it — at release the version bump is the only edit, and the internal build origin never leaks into user output.
- **`discover` is the exclusive agentic-capability surface (Closes #1545)** and auto-builds the framework index from `$AIWG_ROOT` so deployed commands are findable from user projects (#1541); default discover types include Flows (#1540).
- **`address-issues` is skill-only** — the local-only CLI was removed; the command doc routes to the skill.
- **OpenCode** loads `AIWG.md` directive classification via `instructions[]` and wires deployed rules into `opencode.json` (#1542, #1548); deploys `address-issues` + `issue-audit` as commands (#1549).
- **Codex** ships AIWG-owned `/aiwg-mission` and loads `AIWG.md` via `instructions[]` (#1542, #1544).
- **`@pagenary/publisher`** docsite deploy modernized; agentic-sandbox publishes as a docs tenant at `docs.aiwg.io/agentic-sandbox`, cross-linked from the serve/daemon guides.

### Fixed

- **OpenHuman skills install globally** to `~/.openhuman/skills/` like OpenClaw (was project-scope/trust-gated, leaving the Skills library empty) — `6d64b7ac`, #1553; emit the `AGENTS.md` bridge (#1560); capability-matrix reconciled + process-tree detection parity for `openhuman`.
- **Discovery natural-language matching (#1581):** normalize full-sentence queries to keyword phrases, match single-content-token queries, and a relaxed-overlap fallback for verbose questions.
- **Cursor:** emit rules as native `.mdc` (not `.md`); `cleanupOldRuleFiles` stays `.md`-only to preserve operator `.mdc`.
- **OpenClaw:** commands are aggregated (not native slash commands); discover-first bridge + scope default + skills count delivered.
- **Warp:** `WARP.md` regenerated as a lean discover-first managed bridge (was a 17.5k-line aggregate).
- **AGENTS.md** bridge updates in place via managed markers.
- **`aiwg doctor`** discovery check is global-context-aware (no false index warning); `aiwg list` detects deployed providers instead of hardcoding `.claude/` (#1530); Codex skills deploy to `.agents/skills/` only, ending duplicate slash commands (#1531).
- **CLI output** points at the public `github.com/jmagly/aiwg` (was the internal Gitea origin).

### Upgrade notes

- **OpenHuman operators:** `aiwg use sdlc --provider openhuman` now installs kernel skills to `~/.openhuman/skills/` (global). They're loaded by OpenHuman's agent harness immediately. Note: the BETA "Skills Explorer → Installed" tab reads `~/.openhuman/workflows/`, not `skills/`, so skills won't render there yet — an upstream OpenHuman limitation, not an AIWG deploy issue (tracked in #1560).
- **No action required** for existing providers — all changes are additive or self-healing on the next `aiwg refresh` / `aiwg use`.

## [2026.5.13] - 2026-05-29 — "Deploy-scope fix and stale hook-path heal"

Two deploy-path regressions surfaced after the 2026.5.x stable line: every `aiwg use` was scaffolding a duplicated workspace layout that immediately tripped the legacy detector, and every upgrade from a pre-`be3ee551` install left stale `.js` hook command paths in `.claude/settings.json` that crashed Claude Code's SessionStart hook with `MODULE_NOT_FOUND`. Both are fixed here, along with the `@pagenary/publisher 2026.5.4` adoption that was queued in Unreleased.

### Why this matters to users

| What changed                                                               | What it gives you                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Fresh `aiwg use` no longer reports `migration: partial`**                | The six non-SDLC framework manifests (`forensics-complete`, `knowledge-base`, `media-curator`, `media-marketing-kit`, `research-complete`, `security-engineering`) now declare their `memory.creates` scaffolding under the scoped `.aiwg/frameworks/<id>/...` location instead of a parallel top-level `.aiwg/<name>/...` tree. SDLC's documented top-level artifact dirs (`.aiwg/requirements/`, `.aiwg/architecture/`, …) are unchanged. The two divergent `isLegacy` detectors converge on one definition: SDLC top-level + `.aiwg/frameworks/` = intended SDLC layout (not partial); orphan non-SDLC top-level dirs left over from pre-#1516 installs still register so the migration prompt fires once. (Closes #1516.) |
| **`aiwg refresh` heals stale `.js` hook paths in `.claude/settings.json`** | The Claude hooks installer's idempotency check matched by `_aiwg_id` only, so once `aiwg-{session,trace,permissions}.js` was registered in `settings.json` (pre-`be3ee551`, May 10), later refreshes skipped the upgrade and left Claude Code invoking `node .claude/hooks/aiwg-session.js` against a file that no longer exists. The installer now rewrites the `command`, `type`, and `_aiwg_managed` fields on existing AIWG-managed entries when they're out of date and surfaces the rewrite in `result.warnings` so refresh CLI users see what changed. Eliminates the `SessionStart:startup hook error → MODULE_NOT_FOUND at node:internal/modules/cjs/loader:1459` reported on Claude Code 2.1.157.                   |
| **`@pagenary/publisher` bumped `^2026.5.3` → `^2026.5.4`**                 | Picks up the page-renderer frontmatter strip (pagenary#19) — collection blog posts no longer render their YAML frontmatter as visible text above the title on docs.aiwg.io. The collection manifest is unchanged. Adopted via the documented `npm install --min-release-age=0` first-party override per `docs/contributing/versioning.md`. `docs/contributing/publishing-blog-posts.md` updated to drop the now-stale frontmatter-leak caveat.                                                                                                                                                                                                                                                                                |

### Fixed

- **`aiwg use` no longer scaffolds duplicated legacy + scoped workspace layouts (Closes #1516).** Each fresh deploy was creating `.aiwg/forensics/`, `.aiwg/kb/`, `.aiwg/media/`, `.aiwg/marketing/`, `.aiwg/research/`, `.aiwg/security-engineering/` AND the scoped `.aiwg/frameworks/<id>/...` equivalents, then `aiwg status --probe` surfaced `migration.status: "partial"` because the SDLC legacy-dir detector also fired on the canonical SDLC layout that the same deploy emits. Memory.creates paths in the six non-SDLC manifests are now framework-scoped; the workspace-status and framework-detector legacy detectors no longer treat the SDLC canonical layout as "legacy" when `.aiwg/frameworks/` is present; orphan top-level non-SDLC dirs (residue from pre-#1516 installs) continue to be flagged as a migration signal so the prompt fires once and stops.
- **Stale `.js` hook command paths refreshed on `aiwg refresh` (regression on Claude Code 2.1.157).** Pre-`be3ee551` installs (when the package declared `"type": "module"` and hook scripts were `.js`, since renamed to `.cjs`) left settings.json pointing at files that no longer exist after refresh. Claude Code surfaced this on every session start as `SessionStart:startup hook error → Failed with non-blocking status code: node:internal/modules/cjs/loader:1459`. The installer's matched-but-out-of-date branch now rewrites the entry instead of skipping it. Regression test added.

### Changed

- **`@pagenary/publisher` bumped `^2026.5.3` → `^2026.5.4`** (carried from Unreleased — see _Why this matters to users_ above).

### Upgrade notes

- Affected projects with stale `.js` paths in `.claude/settings.json` heal automatically on the next `aiwg refresh` / `aiwg use`. No manual edit required.
- Projects with the duplicated workspace layout from the pre-#1516 deploy bug (any of `.aiwg/{forensics,kb,media,marketing,research,security-engineering}/` present alongside `.aiwg/frameworks/`) will continue to show as flagged by `aiwg status` until the orphan top-level dirs are moved or pruned. The existing template stubs (`forensics/chain-of-custody.md`, `kb/index.md`) carry the only content and can be relocated under `.aiwg/frameworks/<id>/`.

## [2026.5.12] - 2026-05-27 — "Research corpus tooling, engineering blog launch, and release-workflow discipline"

This release lands the bulk of the section9/research-papers tooling merge into the native `research-complete` framework — radar/freshness, profile generation, funder analytics, discovery logging, and a configurable corpus root with a shared parser foundation — and launches the AIWG engineering blog as a single-source-of-truth markdown collection rendered by pagenary 2026.5.3. It also cleans up the Gitea release workflows so the live topology (npmjs.org from GitHub Actions; Gitea owns its own registry mirror only) is reflected in the code.

### Why this matters to users

| What changed                                                     | What it gives you                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Research corpus tooling merged from section9/research-papers** | A radar/freshness subsystem (radar-init/status/report), profile generation (profile-generate, profile-status, `--fm` variant), entity-profile graph analytics (centrality, communities, temporal), funder-network analytics, and discovery-logging + PROF-S curator tooling — all native under `aiwg corpus` / `aiwg index` instead of 26 path-hardcoded scripts. One configurable corpus root + shared parser library. |
| **`aiwg index build` renders corpus markdown views natively**    | by-year/topic/venue/authors/method/model-size/training-pipeline/citation-network plus radar/discovery/funder views are derived from the index in-process — no separate `regenerate_indices.py` step.                                                                                                                                                                                                                    |
| **Index config consolidated into `aiwg.config`**                 | `index.graphs` is now a validated schema field under `.aiwg/aiwg.config`. `.aiwg/.index/` is gitignored by default and `aiwg doctor` checks its freshness.                                                                                                                                                                                                                                                              |
| **Engineering blog source-of-truth at `docs/blog/`**             | One markdown file per post; pagenary 2026.5.3 collection support auto-generates `docs.aiwg.io/blog/index.json` (envelope schema `{title, route, count, generated, posts[]}`) plus `feed.xml` from frontmatter. First post: "How AIWG builds your customized system prompt." Publishing process documented at `docs/contributing/publishing-blog-posts.md`.                                                              |
| **Doc-site CI builds via npm, not a git clone**                  | `docsite-build.yml` / `docsite-deploy.yml` now install `@pagenary/publisher` as a devDependency and run `npx pagenary build:tenants aiwg-docs`; the `GT_ACCESS_TOKEN` clone path is retired and revokable after one clean deploy.                                                                                                                                                                                       |
| **Release-workflow topology clarified**                          | `npm-publish.yml` header + dry-run text now state Gitea-only registry; npmjs.org publishes from GitHub Actions via OIDC. `NPM_TOKEN` documented as a Gitea API token in both Gitea workflows. Operator-rotated the underlying token; first-class fix for #1481.                                                                                                                                                         |

### Added

- **Research-corpus subsystem (epic #1496):**
  - Configurable corpus root + shared parser foundation for radar/discovery/funder parsing (#1497).
  - Radar subsystem: `radar-init` scaffold, `radar-status`, `radar-report`, CLI + skills/template (closes #1498); shared cadence/staleness config extracted.
  - Profile generation: `profile-status` (`find_stale_profiles` port), `profile-generate` (`build_tier1_profiles` port), `profile-generate --fm` (`build_fm_profiles` port), entity-profile template — profile subsystem complete (closes #1502).
  - Corpus authoring templates (reference + citation) (refs #1496).
  - Discovery-logging + PROF-S curator tooling (closes #1499).
  - Entity-profile graph analytics — centrality, communities, temporal (refs #1501; partial).
  - Funder-network analytics (`build_funder_network` port) (closes #1500).
- **Index renderers:** `aiwg index build` renders corpus markdown views natively (#1490 Full A); radar/discovery/funder views (#1492).
- **Engineering blog:** `docs/blog/` collection with frontmatter conventions + first post "How AIWG builds your customized system prompt" (closes #1510); auto-generated manifest + RSS feed via pagenary 2026.5.3 collection support.
- **Publishing process doc:** `docs/contributing/publishing-blog-posts.md` documents the source-of-truth model, frontmatter spec, image placement (`docs/.public/blog/` → `/assets/blog/`), the manifest envelope schema, the publish flow, and the A10–A13 companion roadmap.
- **Doc-site devDependencies:** `@pagenary/publisher` (`^2026.5.3`) and `terser` (`^5.47.1`).

### Changed

- **Index config schema:** `index.graphs` consolidated into `aiwg.config` under a validated schema; `corpus-index-build` config example aligned with `build.py` schema (#1487, #1490, #1491).
- **Doc-site CI** now installs `@pagenary/publisher` from npm and runs `npx pagenary build:tenants aiwg-docs` instead of git-cloning the publisher to `/tmp`; `GT_ACCESS_TOKEN` no longer referenced (#1484, follows the repo rename in #1473).
- **Pagenary devDep advanced** from `2026.5.1` (exact) → `^2026.5.3` (caret) to pick up collection support; first-party adoption via the documented `--min-release-age=0` override per `docs/contributing/versioning.md` (operator-authorized).
- **Blog manifest** is auto-generated by pagenary (envelope object), not hand-maintained; `docs/blog/index.json` removed from source and now lives only as a build artifact at `dist/aiwg-docs/blog/index.json`.
- **`npm-publish.yml`** header + dry-run echo now say Gitea-registry-only; clarifies `NPMJS_TOKEN` is referenced only by the `if: false` legs and is revokable. Closes the docs/text half of #1481.

### Fixed

- **`dist/` build hygiene (#1512):** rebuilt the CLI's `dist/` on a checkout where it had been cleaned/absent; documented the root cause (`.mjs`/JSON/YAML files are _copied_ into `dist/src/` by `build:copy-mjs`, separate from `tsc`). Filed #1513 for a `doctor` guard so a missing build fails loud + actionable next time.
- **`.aiwg/.index/`** is now gitignored by default and excluded from accidental commits; doctor surfaces freshness.

### Known follow-up

- **pagenary#19** — page renderer still shows YAML frontmatter as visible text on docs.aiwg.io (the auto-generated manifest is unaffected). Clean rendering arrives when pagenary lands the render-side strip and ages past `min-release-age`.
- **#1486** — fix 53 pre-existing broken internal doc links and re-enable `strictLinks: true` on `docsite-build`.
- **Epic #1496 remaining clusters** — sidecar lint & metadata repair (#1503), induction quality (#1504), citation-graph densification (#1505), integrity / submission-risk scan (#1506); `needs-infrastructure` items: scanned-page vision extraction (#1507) and Fortemi import (#1508, deferred). Entity-profile graph analytics (#1501) is partial.
- **#1513** — `aiwg doctor` should detect a missing/incomplete `dist/` and emit an actionable error.
- **Provider field-validation cluster** (#1405 / #1407–1415) remains correctly `blocked:field-validation` pending per-provider field reports.

### Tests

Release-prep verification for this line:

```bash
npm run check:versions
npm run typecheck
npm run build:cli
npm test
npm run uat
```

### Migration notes

No breaking changes.

- If you forked AIWG and kept a hand-maintained `docs/blog/index.json`, remove it before building — pagenary 2026.5.3 generates the file into the build output now, and a committed source copy is redundant/stale.
- Co-located post images (`docs/blog/images/*.png`) are _not_ served by pagenary; place blog images under `docs/.public/blog/<file>.png` and reference them via the absolute `/assets/blog/<file>.png` URL. The publishing-process doc covers this.
- Pagenary advanced from `2026.5.1` to `^2026.5.3`. The `min-release-age=7` supply-chain gate was bypassed for the bump per the documented `--min-release-age=0` override since pagenary is first-party (`roctinam/pagenary`).

## [2026.5.11] - 2026-05-25 — "Provider detection, local issue sync, and media transcript prep"

This patch release hardens AIWG's cross-provider workflow plumbing, adds local issue-tracker synchronization paths, and documents the current code-to-docs audit before the next stable tag. It also ships the first concrete time-based media primitive while keeping the larger research handoff work explicit as follow-up scope.

### Why this matters to users

| What changed                              | What it gives you                                                                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Codex-aware provider detection**        | Mixed Claude/Codex workspaces now prefer the active Codex runtime where appropriate, so refresh and regenerate flows target the right provider files.                                      |
| **Local issue sync workflows**            | Projects can import/export local issue stores, run live tracker sync, and document conflict handling without guessing which issue backend is active.                                       |
| **Media transcript sidecars**             | Media-curator can now surface a transcript sidecar workflow for acquired audio/video, including source metadata, hashes, timestamps, and degraded plans when local STT tooling is missing. |
| **Security and supply-chain scaffolding** | Security-engineering gained CI emitters, banned-API scaffolds, DFIR readiness routing, and supply-chain audit documentation.                                                               |
| **Release and docs hygiene**              | Release config now records the broad doc-sync scope for all agentic/code sources plus repository Markdown, and release tags are routed through the dedicated signing wrapper.              |

### Added

- Local issue import/export and live sync workflows, plus documentation for migration, conflicts, backups, and credentials.
- `transcribe-media` media-curator skill with a sample transcript sidecar and discovery coverage.
- Security-engineering cycle-1 scaffolds for banned APIs, sanitizer/fuzzing CI emitters, disclosure tracking, DFIR readiness, and external npm supply-chain audit provenance.
- Community, browser-control, and Omnius integrator documentation surfaces.

### Changed

- Codex provider detection now uses runtime/process markers and mixed-workspace regression coverage for `regenerate`, `refresh`, `steward`, and related provider-selection paths.
- Media-curator docs now describe transcript sidecars and research handoff preparation alongside archive curation.
- Release configuration doc-sync guidance now includes all of `agentic/code/` and all repository Markdown files, reflecting where AIWG capabilities actually live.
- Release tagging is configured to use `tools/release/cut-tag.sh` instead of a raw `git tag` command so the release signing key remains separate from the regular commit key.
- The system-wide `cli-secondary` rule now states that raw CLI commands augment skill workflows; skills remain responsible for orchestration, final formatting, presentation, synthesis, gates, and recovery.
- Claude Code external loop launches now default-disable 1M-context model variants unless `CLAUDE_CODE_DISABLE_1M_CONTEXT` is explicitly set, with docs covering the credit-account tradeoff and opt-in path.
- Project signing-key split is documented in `AGENTS.override.md` and `.aiwg/release-process.md`: regular commits use the host commit key, while annotated release tags use the AIWG release key.

### Fixed

- Channel sync and refresh provider-detection tests were stabilized.
- Docsite deployment now normalizes the deploy root and verifies release artifacts more directly.
- Address-issues and agent-loop paths were hardened, including malicious issue-body handling and stale-window closure auditing.
- Media transcript discovery now routes `transcribe media` to the media-curator skill.

### Known follow-up

- The time-based media research epic remains open for REF templates, timestamp citation policy, citation sidecars, `induct-media`, and quickref/generated-guidance discoverability.
- Cargo/Rust crate supply-chain discovery still routes to npm-specific audit guidance first and remains tracked as follow-up work.
- Provider field-validation claims remain limited to sessions already evidenced in the issue tracker; remaining providers still need real session validation.
- A repo-wide audit is open as #1480 to align docs, quickrefs, skill bodies, and generated guidance with the skill-first CLI augmentation rule.

### Tests

Release-prep verification for this line:

```bash
npm run check:versions
npm run typecheck
npm run build:cli
npm test
npm run uat
```

### Migration notes

No breaking changes. Projects using local issue stores should review `docs/local-issues.md` before enabling live sync so tracker direction, conflict handling, and credential sourcing are explicit.

## [2026.5.10] - 2026-05-19 — "Beginner onboarding wizard + docs"

This patch release adds a guided first-run path for new users and restores the literal meaning of `aiwg use all`.

### Why this matters to users

| What changed                                                          | What it gives you                                                                                                                                                                            |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`aiwg wizard` walks first-time setup**                              | Provider choice, profile selection, execution mode, and verification in a single guided flow. JSON output stays plan-only for automation; unattended execution requires `--non-interactive`. |
| **`aiwg use all` deploys the full surface again**                     | The literal meaning is restored. Workspace-aware filtering moves to `aiwg use --workspace-signals` (preview) and `aiwg use --profile <name>` (deploy filtered).                              |
| **`aiwg status --probe --json` reports engagement deterministically** | Distinguishes configured, partially configured, and repair-needed workspaces. Malformed local config returns repair guidance instead of raw parse failures.                                  |
| **Full deploy summary separates native vs discoverable skills**       | The capability index build prints a discoverable-skill count alongside the platform-native count so the budget story is legible.                                                             |
| **Beginner docs refreshed**                                           | Provider handoff, scope and recovery, onboarding validation, share/demo workflows, and current onboarding research.                                                                          |

### Added

- `aiwg wizard` interactive onboarding flow with provider/profile/mode/verification steps.
- Beginner documentation: `docs/beginner-first-success.md`, `docs/beginner-provider-handoff.md`, `docs/beginner-scope-and-recovery.md`, `docs/beginner-onboarding-validation.md`, `docs/beginner-share-demo-assets.md`, `docs/beginner-research-refresh-2026.md`, and `docs/beginner-aiwg-language-map.md`.
- AIWG.md context finalization includes engagement verification guidance without adding generated attribution footers.

### Changed

- `aiwg use all` deploys every framework, addon, and deployable extension by default.
- `aiwg use --workspace-signals` previews a workspace-aware plan; `aiwg use --profile <name>` deploys a filtered profile.
- Skills/commands unification guide describes provider-specific command mirroring without exposing internal tracker references.
- Release navigation manifest includes the current and immediately previous patch release.
- security-auditor agent discipline tightened; rolling `audit.md` rollup added.

### Fixed

- Windows doctor and skill registration hardened against path-handling edge cases.
- Claude provider command-mirror deduplication so wrapper commands don't double-deploy.
- Docsite release deploy verification covers the v2026.5.10 announcement file.

### Tests

- `npm run typecheck`
- `npm run build:cli`
- `npx vitest run --config config/vitest.config.js test/unit/cli/wizard.test.ts`
- `npx vitest run --config config/vitest.config.js test/unit/cli/handlers/use-workspace-filter.test.ts`
- `npm test`

### Migration notes

If you depended on `aiwg use all` deploying only the workspace-aware subset, switch to `aiwg use --profile <name>` or `aiwg use --workspace-signals` followed by an explicit `aiwg use` invocation for the previewed set.

## [2026.5.9] - 2026-05-18 — "Workspace deploy + command surface parity"

This patch release fixes the workspace-aware `aiwg use all` deployment flow and restores operator workflow discoverability across providers after the skills-first pivot.

### Why this matters to users

| What changed                                             | What it gives you                                                                                                                                                                                                                                |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`aiwg use all` deploys the workspace-aware plan once** | The auto-selected framework/addon plan no longer re-enters the full post-deploy flow for every selected framework. Users avoid repeated capability-index builds, repeated reload messages, and duplicate hook backup lines.                      |
| **Operator skills are mirrored as provider commands**    | Workflows such as `aiwg-setup-project`, `aiwg-update-claude`, and `aiwg-update-agents-md` are copied to each provider's command surface where possible, so slash/command workflows remain locatable even when the canonical artifact is a skill. |
| **Provider command paths were normalized**               | OpenCode and Warp now have explicit command directories in the provider deployment map, and fallback command mirroring places command assets in the closest reasonable provider location.                                                        |
| **Doctor guidance points at workspace-aware deploy**     | `aiwg doctor` and listing guidance steer high-skill-count workspaces toward workspace-aware deployment when provider listing budgets are likely to be exceeded.                                                                                  |

### Changed

- `aiwg use all` now computes the workspace-aware framework/addon/extension plan once and deploys selected source directories directly.
- `aiwg use --workspace-signals --dry-run` reports the same workspace-aware subset that `aiwg use all` uses by default.
- Provider deployment now mirrors command-like operator skills into provider command surfaces across supported providers.
- OpenCode and Warp provider definitions now declare command output directories for mirrored operator workflows.
- The legacy full deployment path remains available with `aiwg use all --no-workspace-signals`.

### Fixed

- Fixed issue #1380: `aiwg use all` appeared to run repeatedly because each selected framework triggered the full framework post-deploy flow.
- Fixed user-reported discoverability gap for `aiwg-setup-project`: the skill is still discoverable via `aiwg discover` / `aiwg show skill`, and the workflow is also mirrored onto command surfaces for command-capable providers.
- Added integration coverage that verifies command mirroring for Codex, OpenCode, Copilot, Warp, and Windsurf provider deployments.

### Tests

- `npm run typecheck`
- `npm run build:cli`
- `npx vitest run --config config/vitest.config.js test/integration/deployment-completeness.test.ts`
- `npx vitest run --config config/vitest.config.js test/integration/use-all-deployment.test.ts`
- `npm test`

### Migration notes

No breaking changes. Existing skills remain the canonical source, and command copies are compatibility mirrors for providers and users that still expect command/slash-command workflows. Use `--no-workspace-signals` to force the pre-existing full deployment behavior.

### Links

- Release announcement: [docs/releases/v2026.5.9-announcement.md](docs/releases/v2026.5.9-announcement.md)

## [2026.5.8] - 2026-05-18 — "Fleet discipline + release hygiene"

This release collects the post-2026.5.7 operational hardening work: fleet behavior policies, provider-aware deployment of behavior artifacts, model-tier routing primitives, repo-access preflight, execution-mode ergonomics, status export, daemon/serve reliability coverage, and install-hygiene fixes that keep optional native dependencies out of the default install tree.

### Why this matters to users

| What changed                             | What it gives you                                                                                                                                                                             |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Fleet discipline rules and behaviors** | `aiwg-fleet` adds quiet-bot and quiet-business-bot behavior bundles; `aiwg-utils` adds escalation discipline, tool quota, quiet mode, and repo-access rules for small-budget unattended bots. |
| **Fleet status export**                  | `aiwg status --export json                                                                                                                                                                    | ndjson` and the documented schema give cockpit tools a stable, pull-based machine/workspace health payload. |
| **Repo-access preflight**                | `aiwg repo-access` and the `respect-repo-access-manifest` rule make repository read-scope assumptions explicit before agents rely on paths they may not be able to inspect.                   |
| **Model-tier routing primitive**         | New provider-neutral model routing types/helpers support Tier 0-3 decisions, escalation rationale, and premium confirmation requirements.                                                     |
| **Context parallelism caps**             | `.aiwg/aiwg.config` can declare provider-scoped max parallel subagent limits; generated `AIWG.md` / `AGENTS.md` surfaces those caps and the RLM CLI respects them.                            |
| **Serve/daemon reliability**             | A2A terminal task observation, PTY bridge resilience coverage, sandbox transport fixtures, and daemon tier-1 tests harden the execution stack without requiring a live sandbox in default CI. |
| **Install hygiene**                      | `better-sqlite3` and `@xenova/transformers` are optional peers instead of default install dependencies; SQLite implementation tests now skip cleanly when the optional peer is absent.        |
| **Docsite release checks**               | Notify/deploy workflows now fail on silent release-doc issues and verify the generated SPA section artifact rather than grepping the shell HTML.                                              |

### Added

- `agentic/code/addons/aiwg-fleet/` — new addon with `quiet-bot` and `quiet-business-bot` behavior bundles plus provider activation docs.
- `agentic/code/addons/aiwg-utils/rules/escalation-discipline.md`, `tool-quota.md`, `quiet-mode.md`, and `respect-repo-access-manifest.md`.
- `docs/fleet/status-export-schema.md` for the versioned fleet status export payload.
- `docs/security/repo-access-manifest.md` for explicit repository read-access declarations.
- `docs/providers/behavior-artifacts.md` for provider behavior-artifact support and emulation.
- `src/models/router.ts` and model route decision types for tiered model-routing policy.
- `src/cli/handlers/repo-access.ts` and `src/policy/repo-access.ts`.
- `src/cli/handlers/execution-mode.ts` for execution-mode inspection.
- `src/providers/capability-matrix.ts` and `agentic/code/providers/capability-matrix.yaml`.
- `src/serve/a2a-terminal-observer.ts` and broad serve/daemon contract, unit, and integration fixtures.
- `agentic/code/frameworks/sdlc-complete/skills/issue-audit/` and the `issue-audit` command.
- `agentic/code/frameworks/research-complete/skills/corpus-index-build/build.py`.

### Changed

- Provider deployment now handles behavior artifacts across supported providers, with OpenClaw native support and documented fallback behavior where native lifecycle hooks are unavailable.
- `aiwg status` now supports fleet export modes and expanded status details for installed frameworks, deployments, recent activity, and health flags.
- `aiwg refresh`, `regenerate`, `steward`, plugin commands, writing validation, doctor, and workspace-status paths were tightened for project-local behavior and managed-marker drift.
- `AIWG.md` / `AGENTS.md` generation now surfaces configured parallelism caps and finalization behavior more explicitly.
- `rlm` honors the configured parallelism default, and `rlm-batch` / `rlm-context-management` docs describe the cap-aware behavior.
- Claude model config now defaults standard Sonnet usage to the standard context variant rather than an extended-context default.
- Package install metadata now treats install-heavy native features as opt-in optional peers.

### Fixed

- `discover` indexes canonical framework skills accurately and has regression coverage for framework skill coverage.
- `doctor` tolerates managed-marker hash drift without false-failing normal refresh paths.
- Serve mission accounting and tool resolution were corrected, including A2A terminal task-state observation.
- Context hook finalization now emits the expected provider files.
- `ci.yml` failure after the install-hygiene change is fixed by skipping only the SQLite backend implementation suite when `better-sqlite3` is absent.
- Docsite deploy verification now checks the generated release section file, and notify-site/docsite workflows fail loudly on missing or failed release-doc outputs.

### Tests

- Full local CI-shaped test after the SQLite optional-peer fix: `npm run test:ci` — passed.
- Latest Gitea CI on `main` after the fix: run `2333` — Test and Build passed.
- New/expanded coverage includes model routing, repo access, provider behavior emulation, capability preflight, status/workspace commands, serve/A2A observer paths, PTY bridge resilience, sandbox transport contract fixtures, RLM parallelism resolution, skill-lint companion CLI rules, package metadata install hygiene, and marketplace/package-lock version lockstep.

### Migration notes

No breaking changes for the base CLI. Install-heavy features that depend on `better-sqlite3` or `@xenova/transformers` now require explicit opt-in installation when used directly; graph-backend factory/error-path tests and docs continue to explain that optional setup path.

### Links

- Release announcement: [docs/releases/v2026.5.8-announcement.md](docs/releases/v2026.5.8-announcement.md)

## [2026.5.7] - 2026-05-15 — "RLM search reliability + internal loop routing"

This release tightens two recently updated automation paths: RLM search now preserves the user's query and covers small source files, while `agent-loop` routes to the in-session loop by default unless the user explicitly asks for the external daemon.

### Why this matters to users

| What changed                                           | What it gives you                                                                                                                                                                                                                                                |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`rlm-search --max-parallel` is parsed as an option** | `aiwg rlm-search "find all references to loop structures" --source docs --max-parallel 4` now keeps the full query instead of treating `4` as the query. Unknown flags now fail fast rather than allowing nearby positional values to overwrite the search text. |
| **RLM prep indexes single-chunk files**                | Small docs and source files are included in the prep manifest and search plan. A source tree with only short files no longer produces an empty or partial RLM search.                                                                                            |
| **Prep reuse is coverage-checked**                     | Existing prep indexes are validated for source, file, manifest, and chunk coverage before reuse. Incomplete or stale prep from older runs is rebuilt automatically.                                                                                              |
| **`agent-loop` defaults to the internal loop**         | Normal `agent-loop` requests stay in the current session. External daemon routing is still available through explicit external-loop commands or explicit user intent.                                                                                            |
| **Build-time version lockstep check**                  | `npm run build:cli` now fails if `package.json`, `package-lock.json`, or `.claude-plugin/marketplace.json` disagree on the release version.                                                                                                                      |

### Changed

- `agentic/code/addons/agent-loop/skills/agent-loop/SKILL.md` — bumped to skill version 3.1.0 and updated routing guidance so internal/in-session iteration is the default path.
- `docs/cli-reference.md` — documents `rlm-search --max-parallel` as an accepted alias, and describes the single-chunk prep and prep-index validation behavior.
- `agentic/code/addons/rlm/skills/rlm-search/SKILL.md` — documents coverage-checked prep reuse and single-chunk indexing.
- `package.json` — `build:cli` now runs `check:versions` before compiling, catching release-version drift early.
- `docs/contributing/versioning.md` and `tools/release/cut-tag.sh` — document the Codex/agent-runtime `HOME` vs operator `GNUPGHOME` signing-key gotcha so release agents can find the AIWG release key.

### Fixed

- `src/rlm/cli.ts` — `rlm-search` recognizes `--max-parallel`; unknown flags now produce a CLI error instead of shifting the query positional.
- `src/rlm/cli.ts` — `rlm-prep` writes manifests and chunk files for sources that fit in one chunk, then indexes them for downstream search.
- `src/rlm/cli.ts` — prep index reuse now checks that every expected source file, manifest, and chunk exists before search.
- `tools/workspace/check-marketplace-version.mjs` — now validates `package-lock.json` top-level and root-package versions in addition to marketplace metadata.
- External loop observability from the prior patch line is included in this release train: external session status can surface captured log output when the daemon path is intentionally used.

### Tests

- `test/uat/rlm-cli.uat.ts` adds regressions for single-chunk manifest creation, single-chunk prep indexing, and `rlm-search --max-parallel 4` query preservation.
- `test/unit/workspace/check-marketplace-version.test.ts` adds regressions for package-lock top-level drift, package-lock root-package drift, marketplace drift, and the allowed pre-release marketplace exception.
- Verified locally with `npm run check:versions`, `npm run test -- test/unit/workspace/check-marketplace-version.test.ts`, `npm run uat -- test/uat/rlm-cli.uat.ts`, and `npm run build:cli`.

### Migration notes

No breaking changes. Existing `rlm-search --parallel N` calls continue to work. `--max-parallel N` is now accepted by both the source skill and CLI. Existing `agent-loop` invocations keep working; only the default routing preference changed so external daemon behavior requires explicit external-loop intent.

### Links

- Release announcement: [docs/releases/v2026.5.7-announcement.md](docs/releases/v2026.5.7-announcement.md)

## [2026.5.6] - 2026-05-14 — "Agent-loop completion inference + auto-compact discipline"

Two behavioral upgrades to make long-running and iterative work survive context pressure and reach measurable completion without operator hand-holding, plus a CI workflow ordering fix that prevents v2026.5.5-style stable-publish regressions.

### Why this matters to users

| What changed                                              | What it gives you                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`agent-loop` infers `--completion` from project state** | Run `agent-loop "fix the failing tests"` without `--completion`. A new `infer-completion-criteria` skill walks five evidence layers — task verb → `CLAUDE.md`/`AGENTS.md`/`AIWG.md` Development sections → package manifests (`package.json`, `Cargo.toml`, `pyproject.toml`, `go.mod`, `pom.xml`, …) → CI config (`.github/workflows/`, `.gitea/workflows/`, GitLab/CircleCI/Jenkins) → `.aiwg/` artifacts (test-strategy, related use cases by ID match, prior progress files) — and proposes a measurable criterion with rationale and confidence level. High-confidence proposals auto-adopt with `--auto-criteria`; otherwise the proposal is surfaced for confirm/edit/abort. Refusal path is explicit: tasks like "make it better" with no derivable measurable gate get a refusal with concrete rephrasing suggestions. |
| **New `auto-compact-continue` rule (HIGH)**               | The answer to "should I keep working?" is always YES — until measurable completion criteria are met or the user redirects. Context pressure, long tool output, and crossing iteration N are not scope questions. The rule codifies the auto-compact-and-continue discipline backed by Anthropic's [Effective Harnesses for Long-Running Agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents) and the [Compaction docs](https://platform.claude.com/docs/en/build-with-claude/compaction): write progress files at `.aiwg/working/<task>-progress.md` every 10–15 tool calls (REF-122 aggressive vs passive: 22.7% vs 6% savings), let the platform auto-compact, recover via the AIWG durable substrate (activity log, progress file, git, memory, `CLAUDE.md`/`AGENTS.md`/`AIWG.md`).    |
| **CI: build before tests in `npm-publish.yml`**           | The v2026.5.5 stable publish failed because tests ran before build, and several tests assert on `dist/` output (regression test for #1001). The Gitea workflow now matches `ci.yml`: typecheck → build → test → publish. Without this, the next stable publish would have hit the same failure mode.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

### Added

- `agentic/code/addons/agent-loop/skills/infer-completion-criteria/` — new skill (~280 lines). Deterministic 5-layer inference pipeline with structured YAML output (criterion, verification command, rationale, confidence, alternatives, max-iterations suggestion). Documents edge cases for monorepos, multi-language projects, broken-test suites, use-case acceptance criteria, and the refusal path. Wired into `agent-loop/manifest.json` skills array.
- `agentic/code/addons/aiwg-utils/rules/auto-compact-continue.md` — new HIGH rule (~250 lines). Codifies the auto-compact-and-continue discipline with 8 mandatory rules, interaction with `vague-discretion`/`anti-laziness`/`human-authorization`/`instruction-comprehension`/`skill-discovery`/`activity-log`/`context-budget`, recovery protocol after compaction, named exceptions, and platform applicability across all 10 supported providers. (Landed in v2026.5.5's incident-fix commit f87ba48c; called out in this release for visibility since the user-facing impact is felt now that the agent-loop changes pair with it.)
- Two new research references in companion `research-papers` repo:
  - **REF-909** — Anthropic, _Effective Harnesses for Long-Running Agents_ (Nov 2025). Initializer-agent / coding-agent pattern, `claude-progress.txt`, "failed approaches" as load-bearing artifact across context resets.
  - **REF-910** — Anthropic, _Compaction_ (Claude API Documentation, 2026). Auto-compact mechanics, `## Compact Instructions`, what survives compaction.

### Changed

- `agentic/code/addons/agent-loop/skills/agent-loop/SKILL.md` — completion-inference section now delegates to the new `infer-completion-criteria` skill. The previous inline 7-row Node-centric pattern table is demoted to a "last-resort fallback" with explanatory note. Related-skills list adds `infer-completion-criteria` and `agent-loop-ext`.
- `agentic/code/addons/agent-loop/skills/ralph/SKILL.md` — `--completion` is now optional. Phase 1 initialization invokes inference when omitted; high-confidence proposals or `--auto-criteria` adopt silently, otherwise the user is asked via `AskUserQuestion` (per `native-ux-tools`). Loop also writes the resolved criterion and rationale into the loop's progress file per `auto-compact-continue`. New flag: `--no-infer-completion` for explicit-required behavior.
- `agentic/code/addons/agent-loop/skills/agent-loop-ext/SKILL.md` — same `--completion`-optional treatment for the crash-resilient external loop, with TTY-aware confirmation (interactive: confirm; headless/CI: adopt high-confidence proposals, fail fast with diagnostic on low confidence). Proposal persisted to `.aiwg/ralph-external/<run-id>/inferred-completion.yaml` for crash recovery.
- `agentic/code/addons/agent-loop/agents/ralph-verifier.md` — gained a "Companion skill" section documenting that when the criterion was inferred, the verifier can reference the rationale chain from the progress file / inferred-completion.yaml in its verification reports.
- `agentic/code/addons/agent-loop/manifest.json` — added `infer-completion-criteria` to the skills array.
- `agentic/code/addons/aiwg-utils/manifest.json` — added `auto-compact-continue` to the rules array; `RULES-INDEX.md` updated to 21 rules with the new HIGH-tier entry placed at the top of the index.
- `.gitea/workflows/npm-publish.yml` — Build step now runs **before** Run tests, matching `ci.yml`. Several tests assert on `dist/` output (e.g. `test/unit/cli/validate-metadata-import.test.ts` asserts the import path resolves to `dist/src/plugin/metadata-validator.js`); pre-2026.5.6 the workflow ran tests against stale build output and the stable publish at v2026.5.5 hit this. Inline comment cites the v2026.5.5 incident so future contributors understand the ordering constraint.

### Fixed

- Stable npm publish path: tests now run against current `dist/` artifacts. The v2026.5.5 publish failure mode (test references resolving against stale or missing build output) is closed.

### Migration notes

No breaking changes. Existing `agent-loop` / `ralph` / `agent-loop-ext` invocations with explicit `--completion` continue to work unchanged. The new behavior only activates when `--completion` is omitted.

If you want the old hard-error-on-missing-completion behavior, pass `--no-infer-completion`. If you want CI-style fully-automated runs that adopt the inferred criterion without confirmation, pass `--auto-criteria`.

### Companion: research-papers corpus

The AIWG research corpus at `git@git.integrolabs.net:section9/research-papers.git` gained REF-909 and REF-910 as the load-bearing citations for the new `auto-compact-continue` rule. Both are GRADE LOW (vendor documentation) but authoritative for Claude-specific patterns and reflect production experience from the Claude Code team.

### Links

- [Effective harnesses for long-running agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents) — Anthropic Engineering, Nov 2025
- [Compaction — Claude API Docs](https://platform.claude.com/docs/en/build-with-claude/compaction) — Anthropic, 2026
- REF-122 _Active Context Compression_ (Verma, 2026) — already in corpus; the empirical basis for aggressive in-session compression
- Release announcement: [docs/releases/v2026.5.6-announcement.md](docs/releases/v2026.5.6-announcement.md)

## [2026.5.5] - 2026-05-14 — "Cross-provider discover-first parity"

Two user-facing changes plus the deployment-pipeline fix that makes the
discover-first protocol reach all 10 supported providers on every fresh
`aiwg use` invocation. Companion artifact: the Novice-User Adoption study
(Workstreams A-G), landed under `.aiwg/studies/novice-user-adoption/`.

### Why this matters to users

| What changed                                                  | What it gives you                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`aiwg use` warns when invoked from `$HOME` / `/` / `/tmp`** | First-run protection. When `aiwg use sdlc` runs from a directory with no project signals (`.git`, `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `pom.xml`, `Gemfile`, `build.gradle`, `*.csproj`), AIWG emits a 3-second cancellable warning naming the target directory and pointing at recovery. `AIWG_GLOBAL_INSTALL=1` suppresses the delay; non-cancelled emissions write `warn:no-project-signal` to `.aiwg/activity.log`. Stat-only walk completes in <50ms (CI-enforced). |
| **Discover-first protocol now reaches every provider**        | Before this release, the `skill-discovery` rule (mandates `aiwg discover` before declining a request or improvising a workflow) was deployed only to Claude Code and Cursor. Eight other providers had stale leftover copies or no copy at all. After this release, every provider's `aiwg use` invocation deploys the current rule body to its native rules directory, or — for Warp and Hermes — inlines it into the appropriate aggregation surface (WARP.md and AGENTS.md priming).       |
| **Documented scope-model trade-off (REF-720)**                | `docs/cli-reference.md` and `README.md` now document the project-scope (default) vs user-scope (global install) trade-off side-by-side, citing the REF-720 cross-context-bleed evidence (39% capability drop). ADR-NUA-001 formalizes global install as a first-class supported flow with project-scope remaining the recommended default.                                                                                                                                                    |

### Added

- `src/cli/project-isolation/` — new module (signals.ts, detect.ts, warning.ts, index.ts) wiring the project-isolation warning into `UseHandler.execute()`. 29 unit tests covering per-signal positive cases, walk-depth boundary (MAX_PARENT_DEPTH = 3), Ctrl-C cancellation, env-var suppression, activity-log integration, and a CI-enforced performance gate (<50ms median in a project root).
- `agentic/code/frameworks/sdlc-complete/templates/aiwg-sections/02b-discover-first.md` — new template fragment registered in the aiwg-sections manifest. Ready for downstream wiring once the fragment-based AIWG.md generator returns to the live pipeline.
- `.aiwg/studies/novice-user-adoption/` — full study deliverables across Workstreams A-G (10 baselined documents under `working/`): hookup matrix, read-access audit, wizard design + CW, engagement-surface design + Lee & See trust-calibration analysis, global-install rough-edge inventory, comms drafts, three empirical-question instruments.
- Three new follow-up tracking issues filed and resolved during the study: #1343 (rule deployment), #1346 (Warp aggregation), #1347 (Hermes priming).

### Changed

- `agentic/code/addons/aiwg-utils/manifest.json` — `consolidation.deployIndexOnly` changed from `true` to `false`. Individual rule files (skill-discovery, no-attribution, anti-laziness, etc.) now deploy alongside `RULES-INDEX.md` to every provider's rules directory. Per saved-memory `feedback_parity_no_removal`: always-deploy + adapt — no writer was removed; the deploy set was extended. Closes #1343.
- `tools/warp/setup-warp.mjs` — new `transformRuleToSection()` and `collectAiwgRulePaths()` helpers plus a "## AIWG Rules" aggregation block in `generateAIWGContent()`. Regenerated WARP.md inlines the full aiwg-utils rule bodies (skill-discovery first), turning the previous "0 discover-protocol references" into 101. Closes #1346.
- `tools/agents/providers/hermes.mjs` — `CRITICAL_RULE_DIRECTIVES` extended from Top-6 to Top-7. skill-discovery added as the first directive (governs how the agent interacts with AIWG architecturally). ~1KB compressed, well within the 19KB Hermes AGENTS.md hard cap. Closes #1347.
- `src/mcp/tools/discovery.mjs` — `rule-list` MCP tool description updated to reflect the Top-7 inlining.
- `agentic/code/frameworks/sdlc-complete/templates/copilot/copilot-instructions.md.aiwg-template` — new "Discover-First Protocol (CRITICAL)" section inlined under the AIWG SDLC Framework heading. Copilot reads `.github/copilot-instructions.md` natively, so the inline section reaches Copilot agents at session start.
- `docs/cli-reference.md` — new "Scope models: project vs user (global)" section under `aiwg use` with side-by-side comparison, REF-720 trade-off, and per-provider notes.
- `README.md` — scope-model overview added to "What AIWG Is" with project recommendation, global as first-class supported, REF-720 framing.
- `test/unit/consolidated-rules.test.ts` — 2 tests rewritten to verify the new positive contract (aiwg-utils rules included, skill-discovery in returned set). 53/53 pass.

### Fixed

- `.claude-plugin/marketplace.json` — bumped `metadata.version` from 2026.5.2 → 2026.5.5 to satisfy the PUW-038 (#1139) lockstep check with `package.json`. The marketplace version had drifted across 2026.5.3 and 2026.5.4 releases; this release brings it back into lockstep.
- Stale `.claude/rules/skill-discovery.md` (401 lines) and `.cursor/rules/skill-discovery.md` (334 lines) had drifted from the source-of-truth (400 lines, md5 `93a41b...`). Next `aiwg use` invocation overwrites them with the current source.

### Audit / Documentation

- `.aiwg/studies/novice-user-adoption/working/hookup-matrix.md` — full per-platform discovery-hookup matrix; 10/10 providers structurally parity-fixed across cycles 3 and 4. Field-validation gap (behavioral verification per provider) remains as residual work tracked in #1336.
- Evidence-type taxonomy extension: introduces `deployment-scripted` as an intermediate evidence type between `static-flagged` (file:line reference only) and `scripted` (CI-verifiable behavior). Stronger than static-flagged because it confirms deployment delivers right files to right paths; weaker than full scripted because it does not verify agent behavior on the provider.

### Closed Issues

- #1335 — Workstream B: ship `aiwg use` project-isolation warning
- #1337 — Workstream C: wizard design doc + Cognitive Walkthrough
- #1339 — Workstream E: provider read-access audit
- #1340 — Workstream F: engagement-surface design + trust-calibration framework
- #1341 — Workstream G: 3 empirical questions (informal-but-directional)
- #1343 — Deploy skill-discovery rule to all 8 missing providers
- #1346 — Warp: aggregate aiwg-utils rules into WARP.md
- #1347 — Hermes: surface skill-discovery via MCP + AGENTS.md priming

### Open by Design

- #1336 — Workstream A hookup audit (partial-pass; field-validation sprint required)
- #1338 — Workstream D global-install ADR (awaiting 5-day Discord/Telegram comms window)
- #1342 — Citation-validate sweep (dormant per epic; gated on R-010 mitigation)
- #1344 — Inline discover-first protocol into AIWG.md / WARP.md / copilot-instructions.md (template fragment ready; AIWG.md generator wiring deferred)
- #1345 — Investigate OpenClaw skills-count anomaly

[2026.5.5]: https://git.integrolabs.net/roctinam/aiwg/compare/v2026.5.4...v2026.5.5

## [2026.5.4] - 2026-05-13 — "Hermes parity — full MCP surface"

29 issues (5 epics + 18 stories + 1 hotfix + 5 use cases) closing the
Hermes integration gap. Before this release, Hermes users could reach
only a small fraction of AIWG via MCP — five tools, one a stub. After this
release, Hermes users have feature parity with every other AIWG-supported
provider: 12 core MCP tools always-on, 45+ available via opt-in toolsets,
all 385 standard skills natively discoverable, top-6 CRITICAL rules
inlined into AGENTS.md priming.

### Why this matters to users

| What changed                                          | What it gives you                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Standard skills (~385) now reachable from Hermes**  | Earlier AIWG versions deployed standard skills to `~/.hermes/.aiwg/skills/` — a sibling of Hermes's scanned root, invisible to Hermes's `os.walk()`. Moved to `~/.hermes/skills/.aiwg/` (child of scanned root; recursively discovered). Verified against Hermes v0.13.0 `agent/skill_utils.py:478-489`.            |
| **MCP `discover` + `*-list`/`*-show` tool pairs**     | The post-#1212 discoverability surface (skills, commands, rules, agents, templates) is now reachable over MCP. Hermes can semantic-search AIWG capabilities and fetch full bodies on demand without project-context preload.                                                                                        |
| **`mcp_aiwg_command_run`**                            | One tool dispatches to any of the ~94 allow-listed AIWG CLI commands. Replaces the `workflow-run` stub (which returned parsed metadata but never executed). `shell: false` spawn, destructive ops gated behind `confirmed: true`.                                                                                   |
| **8 opt-in subsystem toolsets**                       | `AIWG_MCP_TOOLSETS=memory,kb,research,activity-log,index,ralph,mc,ops` (or `=all`) exposes 45+ additional tools. Default surface stays lean (~2.5K tokens schema) for small-context local Ollama; toolsets scale on demand.                                                                                         |
| **Top-6 CRITICAL rule priming in AGENTS.md**          | The highest-enforcement AIWG rules (no-attribution, anti-laziness, citation-policy, token-security, versioning, ops-safety) are inlined into the generated AGENTS.md as a ~3K-char priming block. The remaining 23 rules reachable on demand via `mcp_aiwg_rule_show`. AGENTS.md stays well under Hermes's 20K cap. |
| **`.hermes.md` thin pointer emitted at project root** | Hermes loads `.hermes.md` first (priority over AGENTS.md per `agent/prompt_builder.py:1417-1456`). The pointer keeps the actual content in AGENTS.md so it stays usable by other providers (Claude Code, Codex, Cursor). Resolves #1239 doc-debt.                                                                   |
| **Curator-protection for AIWG kernel skills**         | Hermes v0.12.0+ Curator archives stale skills on a 7-day cycle. AIWG-deployed kernel skills are now registered in `~/.hermes/skills/.bundled_manifest` so the Curator excludes them (verified at `tools/skill_usage.py:155-176`). Standard skills under `.aiwg/` are already protected by the dot-prefix rule.      |
| **`delegate_task` API hotfix**                        | Earlier versions of the deployer shipped `delegate_task(skip_context_files=True, skip_memory=True)` in the generated AGENTS.md. Those parameters do not exist on Hermes's actual signature — they're hardcoded internally. Replaced with the correct `delegate_task(goal="...", context="...")` form.               |
| **Idempotent skill-path migration helper**            | Existing operators with skills at the legacy path get them automatically cleaned up on the next `aiwg refresh --provider hermes`. Hash-matches before removal so user-authored files are never touched.                                                                                                             |
| **Hermes-quickstart refreshed against v0.13.0**       | All `agent/`, `hermes_cli/`, `tools/mcp_tool.py` file:line references in the quickstart re-verified against the current Hermes release (commit `942adf6`). Previous docs targeted v0.4.0; refs were drifted by hundreds of lines.                                                                                   |
| **CI drift verifier**                                 | `tools/verify-hermes-citations.mjs` walks every Hermes citation in AIWG docs and verifies it against the pinned Hermes version. CI runs on every PR touching Hermes docs. Pin: `HERMES_VERIFIED_VERSION = '0.13.0'`.                                                                                                |

### Added

- **MCP discovery toolset** (`src/mcp/tools/discovery.mjs`): `discover`, `skill-list`/`-show`, `command-list`/`-show`, `rule-list`/`-show`, `agent-show`, `template-list`/`-show`. All read-only, global-allowed. Spawns `aiwg discover --json` / `aiwg show --json` subprocess for parity with CLI behavior.
- **MCP `command-run` tool** (`src/mcp/tools/command-run.mjs`): allow-listed dispatch against `src/extensions/commands/definitions.ts`. `spawn(cmd, args, {shell: false})` — never shell-interpreted. Destructive commands require `confirmed: true`.
- **8 opt-in MCP subsystem toolsets** (`src/mcp/tools/subsystems.mjs`): memory + reflections, kb, provenance + research-store, activity-log, index, ralph (session-id async pattern), mc (Mission Control), ops. Enabled via `AIWG_MCP_TOOLSETS=<csv>` env var or `aiwg mcp serve --toolsets=<csv>` flag. `=all` enables every known toolset.
- **`generateHermesMd()`** in Hermes deployer: emits `.hermes.md` thin pointer at project root.
- **`updateBundledManifest()`** in Hermes deployer: registers AIWG kernel skills with the Curator for archival exclusion. Preserves pre-existing manifest entries.
- **`migrateLegacySkillPath()`** in Hermes deployer: idempotent cleanup of the legacy `~/.hermes/.aiwg/skills/` path after the new path is verified populated.
- **`tools/verify-hermes-citations.mjs`**: drift detector for Hermes source citations in AIWG docs.
- **`.gitea/workflows/hermes-citations.yml`**: CI workflow runs the verifier on PRs touching Hermes docs.
- **17 new unit tests** in `test/unit/mcp/helpers.test.ts` and `test/unit/mcp/subsystems.test.ts`. All MCP tests passing (46/46).
- **SDLC corpus** in `.aiwg/`: architecture sketch (`sketch-hermes-mcp-parity.md`), risk register, test strategy, 5 use cases (`UC-HMP-{001..005}`).

### Changed

- **`paths.skills`** in `tools/agents/providers/hermes.mjs` moved from `~/.hermes/.aiwg/skills/` to `~/.hermes/skills/.aiwg/`.
- **`generateAgentsMd()`** expanded to inline top-6 CRITICAL rule directives (~3K-char priming block, well under Hermes's 19K hard cap; soft warn at 15K). Pointer to `mcp_aiwg_rule_show` for the other 23 rules.
- **`docs/integrations/hermes-quickstart.md`** refreshed against Hermes v0.13.0. Replaced "What's New in v0.4.0" with "Version compatibility" table. File:line refs updated.
- **`docs/providers/hermes-skill-fields.md`** adds a "Curator protection" section.
- **`docs/cli-reference.md`** documents `aiwg mcp serve --toolsets=` flag and the new core tool surface.
- **`CLAUDE.md`** multi-platform table updated for Hermes; special-cases footnote added.

### Deprecated

- **`workflow-run` MCP tool**: was always a stub. Response body now carries `{deprecated: true, replacement: 'mcp_aiwg_command_run', ...}`. Tool kept for back-compat; new code should use `command-run`.

### Fixed

- **Broken `delegate_task` API in generated Hermes AGENTS.md** (`tools/agents/providers/hermes.mjs:117`). The example `delegate_task(skip_context_files=True, skip_memory=True)` referenced parameters that do not exist on Hermes's actual signature. Replaced with `delegate_task(goal="...", context="...")` plus a one-line note. Every Hermes user since the integration shipped was getting broken example code.

### Issues closed

H1 #1305, E1 #1306, E2 #1307, E3 #1308, E4 #1309, E5 #1310, S20 #1311, S1 #1312, S2 #1313, S4 #1314, S3 #1315, S5 #1316, S6 #1317, S7 #1318, S8 #1319, S9 #1320, S21 #1321, S10 #1322, S11 #1323, S12 #1324, S13 #1325, S14 #1326, S15 #1327, S17 #1328, S22 #1329, S23 #1330, S16 #1331, S18 #1332, S19 #1333 (deferred — no trigger in static tool surface).

## [2026.5.3] - 2026-05-13 — "Mini Shai-Hulud — supply-chain hardening complete"

The full v2026.5.3 release. Every signed-release control modeled in the Mini Shai-Hulud planning doc (#1278) is now wired into the publish pipeline and verified end-to-end against a real release cycle. The pre-releases earlier in this line (rc.0, rc.1) were internal pipeline checkpoints; this is the public release the audit was leading up to.

### Why this matters to users

| What changed                                          | What it gives you                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **npmjs.org provenance attestation**                  | Every published tarball carries a Sigstore-anchored attestation linking it to a specific GitHub Actions workflow run and source commit. Verify with `npm view aiwg@2026.5.3 --json \| jq .dist.attestations` or `npm audit signatures`.                                                               |
| **Cosign keyless tarball signature**                  | Registry-independent signature over the tarball bytes. Works whether you pulled from npmjs.org, Gitea bundled npm, or any mirror. Verify with `cosign verify-blob`.                                                                                                                                   |
| **CycloneDX SBOM (signed)**                           | Full direct + transitive dep inventory shipped as a release asset and signed with the same Sigstore identity. Feed into Grype/Trivy/Dependency-Track for vulnerability scans.                                                                                                                         |
| **Signed maintainer git tag**                         | Tag is gpg-signed by `AIWG Release Signing <release@aiwg.io>` (fingerprint `FE9272F0BC5781E1DE77FAAA719AB63879E84CE8`, ed25519, expires 2031-05-11). CI refuses to publish any release whose tag does not verify.                                                                                     |
| **6 signed assets on both GitHub and Gitea releases** | Tarball + .sigstore, release manifest + .sigstore, SBOM + .sigstore — mirrored across both registries so verification works regardless of where you got AIWG.                                                                                                                                         |
| **Tarball top-level allowlist**                       | Every release lints what gets included in the published tarball. No surprise files.                                                                                                                                                                                                                   |
| **`npm audit signatures` gate at publish time**       | The publish step itself runs `npm audit signatures` against the dep tree. If a dep's registry signature is invalid, the publish blocks.                                                                                                                                                               |
| **7-day release-age gate**                            | `npm install`/`npm update` against AIWG (and any project that opts in to the same pattern) refuses to resolve dependency versions younger than 7 days. Newly-published malicious versions can no longer enter your lockfile. **Requires npm 11.5+ on your dev machine** — `npm install -g npm@^11.5`. |
| **Dep-source policy lint**                            | `npm run lint:dep-sources` blocks `git+`, `github:`, tarball-URL, `file:`, `link:` dep sources in `package.json` and `package-lock.json`. Runs every CI build.                                                                                                                                        |
| **Pinned CI containers + actions**                    | Every CI workflow pins containers by sha256 digest and actions by 40-char commit SHA. The pin manifest lives in `ci/digests.txt`. No `:latest` anywhere in production paths.                                                                                                                          |

### Adopting the same pattern in your projects

This release ships new skills for downstream users who want to harden their own npm packages the same way:

- `supply-chain-hardening-quickstart` — orchestrates the user-side hardening pass
- `npm-supply-chain-audit` — audits lifecycle scripts, Git dependency sources, publish-token exposure, and verifier docs
- `npm-release-age-gate` — configures and reviews 7-day / 10-day release-age policies
- `supply-chain-trust` — covers signed tags, provenance, tarball signatures, SBOMs, pinning, and broader trust-chain design

See `docs/security/supply-chain-hardening.md` for the end-to-end walkthrough. The release-publisher note is explicit: npm trusted publishing requires npm 11.5.1+ and Node 22.14+; AIWG's release workflow uses Node 24 so the current npm 11.x line is available without a workflow-local npm upgrade.

### Requirements for the supply-chain controls to be effective

- **Consuming AIWG**: Node 20+ stays fine for the CLI. Provenance verification is optional but recommended — `npm install -g npm@^11.5` to enable `npm audit signatures` and the release-age gate to fire on your machine.
- **Contributing to AIWG**: npm 11.5+ on your dev machine. The release-age gate fires on every `npm install`/`npm update` — without it, the protection is missing.
- **Adopting the pattern for your own packages**: Node 22.14+ and npm 11.5.1+ for OIDC trusted publishing on npmjs.org. Or jump straight to Node 24.x, which is what AIWG's CI now runs on.

### References

- `docs/releases/v2026.5.3-announcement.md` — full release announcement
- `docs/security/supply-chain-hardening.md` — apply the same pattern to your own package
- `docs/releases/verifying.md` — verify an AIWG release end-to-end
- `SECURITY.md` — maintainer signing key fingerprint, private reporting channel
- [#1278](https://git.integrolabs.net/roctinam/aiwg/issues/1278) — supply-chain hardening epic (Track A close-out)

## [2026.5.3-rc.1] - 2026-05-12 — "Mini Shai-Hulud — OIDC-only publish path"

Supersedes [2026.5.3-rc.0]. Three CI fixes since rc.0 plus a workflow-deactivation pass to clear the dual-publish race that prevented provenance attestation from landing.

### Fixed in CI

- **Signed-tag verify on tag-push checkout**. `actions/checkout@v4` on tag-push events writes `refs/tags/<tag>` as a commit ref (not the tag object) by default, so `git tag -v` failed with "cannot verify a non-tag object of type commit." Adding `fetch-tags: true` to the checkout produced a refspec collision (both fetches target `refs/tags/<tag>`). Fix: explicit `git fetch +refs/tags/X:refs/tags/X --depth=1` step after checkout (commits `33cf1c77` + `0fa4dd52`).
- **Disabled Gitea-side npmjs.org publish** to clear the race that landed rc.0 without provenance. The Gitea workflow's `NPMJS_TOKEN`-based publish won the race against the GH Actions OIDC path, leaving npmjs.org's `aiwg@2026.5.3-rc.0` without a provenance attestation. rc.1 ships with the four Gitea npmjs.org publish/affirm steps `if: false`-gated and the GH Actions OIDC workflow as the sole publisher. NPMJS_TOKEN stays in Gitea (unused) pending operator revocation after rc.1 verifies clean.

### What rc.1 verifies

Same pipeline as rc.0 plus the fixes above:

- Cryptographically signed git tag (#1299 / A9) — verified
- OIDC trusted publishing on npmjs.org with provenance attestation (#1283 / A5) — **now actually exercised**
- Cosign keyless tarball signing with `.sigstore` bundles (#1287 / A8) — fires from the GH Actions workflow
- CycloneDX SBOM via syft (#1288 / A13) — fires from the GH Actions workflow
- `npm audit signatures` gate (#1288 / A12) — green at publish time
- Tarball top-level allowlist (#1288 / A11) — green
- 7-day release-age gate (#1290 / A15) — enforced via npm 11.5+
- Dep-source policy lint (#1300 / A20) — green

Operator follow-ups (now unblocked): revoke NPMJS_TOKEN on Gitea + npmjs.org once rc.1 lands clean; delete the `if: false`-gated blocks in a future commit.

## [2026.5.3-rc.0] - 2026-05-12 — "Mini Shai-Hulud supply-chain hardening — Track A complete (no provenance)"

First end-to-end pre-release exercising the new supply-chain pipeline. Track A of the Mini Shai-Hulud hardening campaign (#1278) ships complete across this release: 13 issues across 8 waves landed since v2026.5.2. Wave 9 (user-facing capabilities — Track B) ships in v2026.5.3 stable.

This rc.0 is the first AIWG release published under the new flow: cryptographically signed git tag (#1299), CI verify gate before any publish step, OIDC trusted publishing on npmjs.org with provenance attestation (#1283), cosign keyless tarball signing with `.sigstore` bundles attached to both registries (#1287), CycloneDX SBOM generation (#1288 / A13), `npm audit signatures` gate (#1288 / A12), tarball top-level allowlist (#1288 / A11), 7-day release-age gate (#1290), and dep-source policy lint (#1300). The full risk-closure tally is 9 of 10 modeled scenarios fully closed; the remaining one (S9) is deferred to a separate AI-runtime-boundary threat model per planning doc § Out of Scope.

### Highlights

| What changed                                | Why you care                                                                                                                                                                                                                                                                |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Signed tags + cosign tarball signatures** | Every release artifact is verifiable offline against a maintainer key + Sigstore transparency log. Consumers verify with `cosign verify-blob` per `docs/releases/verifying.md`.                                                                                             |
| **npm provenance attestation**              | npmjs.org publishes carry a provenance attestation linking the tarball to the GitHub Actions workflow run + source commit SHA. Verify with `npm view aiwg@<v> --json \| jq .dist.attestations`.                                                                             |
| **6 signed release assets per release**     | Tarball, tarball .sigstore, release-manifest.json, manifest .sigstore, CycloneDX SBOM, SBOM .sigstore — present on both GitHub and Gitea releases.                                                                                                                          |
| **Release-age gate**                        | npm refuses to resolve any dependency version published less than 7 days ago. Newly-published malicious versions can no longer enter the lockfile during contributor `npm install`/`npm update`. Requires npm 11.5+ — `npm install -g npm@^11.5` once on every dev machine. |
| **Dep-source lint**                         | `npm run lint:dep-sources` blocks `git+`, `github:`, tarball-URL, `file:`, `link:` dependency sources in `package.json` and `package-lock.json` — every CI run, not just at publish time.                                                                                   |
| **Removed postinstall lifecycle hook**      | The script was benign, but the _capability_ was the Shai-Hulud propagation primitive. `aiwg doctor` now handles the PATH-check UX.                                                                                                                                          |

### Security

- **PR-trigger workflow audit + same-repo guards** (#1289 — Wave 8 of #1278). Audit finding F7 / threat scenario S2 (workflow injection / fork-PR secret extraction) called for an audit of every `.gitea/workflows/` workflow that triggers on `pull_request`. Primary-source review of the Gitea source code at [`models/secret/secret.go` `GetSecretsOfTask`](https://github.com/go-gitea/gitea/blob/main/models/secret/secret.go) lines 160-165 settled the open question from #1284's audit notes: user-defined secrets (`NPM_TOKEN`, `NPMJS_TOKEN`, `GT_ACCESS_TOKEN`) are NOT exposed to fork PRs by default in current Gitea — only the auto-issued `GITHUB_TOKEN`/`GITEA_TOKEN` per-run token is, and that token is further clamped by `models/actions/token_permissions.go` `restrictCrossRepoAccess`. The audit walked the five PR-triggered workflows: `docsite-build.yml` (fork-PR guard from #1284 already in place; comment updated to reference this audit), `skill-lint-pr.yml` (only references the auto-issued per-run token, not a user secret; security analysis documented inline at top of file so future reviewers don't re-litigate it), `metadata-validation.yml` (no secret references; confirmed PR-safe), `ci.yml` (no secret references; install-script surface mitigated by A15 #1290 release-age gate and A20 #1300 dep-source lint), `conformance.yml` (label-gated via `conformance:full` for PR runs; verified working). A new "PR-trigger workflow hardening" section in `.gitea/workflows/README.md` documents the reusable guard snippet (two variants — fork-PR guard `if: ${{ gitea.event.pull_request.head.repo.fork != true }}` and same-repo guard `if: ${{ github.event.pull_request.head.repo.full_name == github.repository }}`), explains why step-level guards are preferred over job-level (preserves fork-PR validation value), and explains why `pull_request_target` is not the right answer here. Per-workflow disposition matrix + alternatives (blanket no-secrets rule, `pull_request_target`, manual `/safe-to-test` label gate, dedicated PR-runner pool) recorded in `.aiwg/architecture/adr-pr-trigger-hardening.md`. Criticality is informational + defense-in-depth: Gitea's runtime already does the right thing; the guard on `docsite-build.yml` survives the runtime-regression scenario, and the documentation makes the secret-handling intent local-and-visible in each workflow rather than implicit-and-global. No workflow logic changed beyond the docsite comment update; the surface of `grep -n "secrets\." .gitea/workflows/*.yml` is unchanged.
- **Release-age gate on dep resolution** (#1290 — Wave 7 of #1278). New `.npmrc` at repo root sets `min-release-age=7`: npm refuses to resolve any dependency version published less than 7 days ago into the lockfile. Closes the brand-new-malicious-publish-window attack class (the same Mini Shai-Hulud pattern that triggered the rest of #1278) — a freshly published malicious version of a transitive dep can no longer enter AIWG's tree during a contributor's `npm install <pkg>` or `npm update`; the gate forces it to survive 7 days of public exposure first, giving npm, the maintainer, and the security community time to notice and yank. The 10-day high-sensitivity profile is documented as an `AIWG_MIN_RELEASE_AGE_HIGH=10` env-var override pattern for publish workflows + major version bumps. `min-release-age` requires npm 11.5+ — earlier versions silently ignore the config — so contributor docs (`docs/contributing/versioning.md` § Release-age policy) make the requirement explicit, and both publish workflows (`.gitea/workflows/npm-publish.yml`, `.github/workflows/npm-publish.yml`) now run `npm install -g npm@^11.5` before `npm ci` as defense-in-depth (CI's `npm ci` against a locked tree is a no-op for the gate, but publish is the most security-sensitive moment AIWG has and the upgrade costs ~5s). The release-age gate is the seventh and final Wave 7 control of the supply-chain hardening campaign; the workspace-migration spike (#1301 / A21) closed as a no-op with the ADR at `.aiwg/architecture/adr-pnpm-workspace-migration.md` recording why `.npmrc` is the right shape over `pnpm-workspace.yaml minimumReleaseAge` given AIWG's current monorepo state. Threat-model effect of either shape is equivalent — both block the same attack class — but the `.npmrc` path costs zero workflow migration and zero refactoring of `src/serve/executor-registry.ts`'s ajv createRequire pattern. Contributors: run `npm install -g npm@^11.5` once on every dev machine. Operators: the gate is silently ignored by older npm but the threat model isn't degraded (existing `npm ci` paths weren't the attack surface — lockfile-regeneration was). Companion docs updated: `docs/contributing/dependency-sources.md` § Lockfile regeneration + the release-age gate notes the interaction with A20.
- **Publish-time evidence — tarball audit, audit signatures, SBOM** (#1288 — Wave 6 of #1278). Three publish-time CI gates land together: A11 (tarball top-level allowlist), A12 (`npm audit signatures` gate), and A13 (CycloneDX SBOM via syft). A11 catches the Mini Shai-Hulud injection class where an attacker pushes a commit that adds a new file at the tarball ROOT (`router_init.js`, `prepare.sh`); without A11, A8's cosign signature would happily sign the tampered artifact because A8 attests "this came from our workflow," not "this matches a known structure." A new scanner at `tools/lint/tarball-audit.mjs` runs `npm pack --dry-run --json`, extracts unique top-level entries, and diffs against `ci/expected-tarball-top-level.txt` (12 entries: `agentic`, `apps`, `bin`, `CLAUDE.md`, `dist`, `LICENSE`, `man`, `package.json`, `plugins`, `README.md`, `templates`, `tools`). A12 closes the upstream-package-compromise gap A20 (#1300) couldn't reach: another scanner at `tools/lint/audit-signatures.mjs` runs `npm audit signatures --json` and cross-references failures against a time-bounded waiver file at `ci/npm-audit-signatures-waivers.yaml` — "invalid" signatures are never waiveable (tampering signal); "missing" signatures are waiveable with a non-expired entry; expired waivers fail. Current state: zero waivers, all 377 packages have verified registry signatures. A13 adds CycloneDX SBOM generation via syft v1.18.0 — chosen over `@cyclonedx/cyclonedx-npm` because it's a single Go binary with zero npm-dep-graph impact (the npm alternative would add a multi-dep build tool to a workflow whose entire point is reducing dep surface). syft is installed from a tag-pinned raw GitHub URL (`raw.githubusercontent.com/anchore/syft/v1.18.0/install.sh`) with the install script's SHA-256 logged on every CI run for drift detection; strict-SHA enforcement is opt-in via a commented `ENFORCE_INSTALL_SHA` block the operator fills after the first verified run. SBOM is signed with the same keyless cosign OIDC identity that signs the tarball and manifest, producing `aiwg-X.Y.Z.cdx.json.sigstore`. All wired into `.gitea/workflows/npm-publish.yml` (both pre-release and stable jobs, before any publish step), `.github/workflows/npm-publish.yml` (same), AND `.gitea/workflows/ci.yml` for A12 only (so signature regressions surface on every push, not just at publish time). `.gitea/workflows/upload-release-sigs.yml` extended to mirror the two new SBOM assets to the Gitea release alongside the existing four — six release assets total per release going forward. Consumer-facing SBOM verification documented in `docs/releases/verifying.md` with the same `cosign verify-blob` invocation pattern as the tarball signature, plus SCA-scanner integration examples (Grype, Trivy, Dependency-Track). ADR at `.aiwg/architecture/adr-publish-time-evidence.md` documents rationale, alternatives (exact-file-list manifest, hard-fail-no-waivers, `@cyclonedx/cyclonedx-npm`, `anchore/sbom-action`), and trade-offs (syft install-script pinning model, A12 waiver expiry semantics, A11 maintenance touch frequency).
- **Cosign keyless tarball signing on every release** (#1287 — Wave 5 of #1278). Audit finding F8 / threat scenario S4 (mid-flight tarball replacement on a mirror) called for an artifact-level, registry-independent signature alongside the npm provenance attestation (#1283 / A5 — which only travels with npmjs.org metadata) and the signed git tag (#1299 / A9 — which proves who tagged, not what was built). Wave 5's A8 closes the gap: after `npm publish --provenance` succeeds, `.github/workflows/npm-publish.yml` now installs cosign v2.6.1 via `sigstore/cosign-installer@v3.10.1` (SHA-pinned `7e8b541eb2…` in `ci/digests.txt`) and runs `cosign sign-blob --bundle` against the published tarball using the workflow's ambient GitHub Actions OIDC token. The bundle format produces a single self-contained `.sigstore` file carrying signature + Fulcio short-lived cert + Rekor transparency-log entry, verifiable offline against the public Sigstore log. A `release-manifest.json` containing tarball SHA-256, version, tag object SHA, commit SHA, and workflow run URL is also signed, providing an audit bridge between the published artifact and this CI run. All four assets (tarball, tarball `.sigstore`, manifest, manifest `.sigstore`) land on the GitHub release via the workflow's ephemeral `GITHUB_TOKEN`. A new manual operator workflow at `.gitea/workflows/upload-release-sigs.yml` (`workflow_dispatch` with a tag input) mirrors the four assets to the Gitea release using `gh release download` against the public GitHub mirror (no GH auth) plus the existing `NPM_TOKEN` for the Gitea release-asset API — no new write token required, deliberately avoiding the token-surface expansion the alternative auto-mirror would have caused. Consumer-facing verification documented in `docs/releases/verifying.md` (now covers all three controls: provenance, signed tag, cosign signature). Release runbook in `docs/contributing/versioning.md` documents the one-command post-release sig-mirror ritual. ADR at `.aiwg/architecture/adr-tarball-cosign-signing.md`. The cosign signature is registry-independent — verifies the same way regardless of which registry the tarball came from, closing the long-standing "Gitea-bundled-npm install has no provenance chain" gap that #1286 (A10) could only address with operator-hygiene controls. Forward-going only: releases before the first A8 publish do not carry `.sigstore` bundles.
- **npmjs.org publishing moves to GitHub Actions with OIDC trusted publishing + provenance** (#1283 / spike #1295 — Wave 4 of #1278). The audit (finding F2, threat-model scenario S1 — release-key compromise) called for retiring the long-lived `NPMJS_TOKEN` in favor of npm trusted publishing. As of 2026-05-12 the [npm trusted-publishers documentation](https://docs.npmjs.com/trusted-publishers) lists GitHub Actions and GitLab CI/CD as supported providers — Gitea Actions is not in the matrix, and the runtime requires Node 22.14.0+ and npm 11.5.1+ regardless of provider. Spike #1295 picked the GH-Actions path on the existing public mirror (`github.com/jmagly/aiwg`); this commit ships the new workflow. New file `.github/workflows/npm-publish.yml` triggers on tag push to the mirror, sets `permissions: id-token: write` to enable OIDC negotiation against npmjs.org, runs `tools/ci/verify-signed-tag.sh` (#1299 / A9) as the same hard cryptographic gate as the Gitea workflows use, builds and tests, runs `npm publish --provenance --access public`, then verifies the provenance attestation actually landed (`npm view aiwg@<v> --json | jq .dist.attestations` must be non-null — catches the failure mode where publish succeeds but provenance silently doesn't emit), and finally verifies the dist-tag points at the new version. The workflow container is `node:22@sha256:62e4daa6…` (22.22.2-bookworm) per the pinning policy; `actions/setup-node@49933ea5…` (v4.4.0) is the new SHA pin. Both pins land in `ci/digests.txt`. The Gitea-side `.gitea/workflows/npm-publish.yml` keeps both legs operational during the transition with deprecation-comment blocks documenting the phase-out. Operator removes the Gitea-side npmjs.org publish steps + revokes `NPMJS_TOKEN` after the first verified OIDC release on the GH mirror. Consumer-facing verification procedure (provenance + signed-tag) at `docs/releases/verifying.md`. ADR at `.aiwg/architecture/adr-npmjs-org-via-github-actions.md`. Pairs with #1286 (A10 — Gitea compensating controls) which governs the Gitea-registry leg that stays on Gitea Actions.
- **Gitea release-gate compensating controls** (#1286 — Wave 4 of #1278). Gitea Actions ignores the `environment:` keyword (see [docs.gitea.com/usage/actions/comparison](https://docs.gitea.com/usage/actions/comparison)) so the GitHub-Actions-style deployment-protection-rule surface is unavailable for the Gitea-side publish flow. Audit finding F6 asked for a bundle of compensating controls. What lands here is the bundle's "release-record + operator hygiene" half: `gitea-release.yml` now embeds a permanent approval record (`Approved by: <github.actor>` + UTC timestamp) into every Gitea release body, sitting next to the artifacts where any consumer can audit it; `.gitea/workflows/README.md` gains a "Release-secret policy" section documenting `NPM_TOKEN` (Gitea API token, `gta_…`) vs `NPMJS_TOKEN` (npmjs.org token, being phased out by #1283) vs `GT_ACCESS_TOKEN` (docsite-only); and `docs/contributing/secret-rotation.md` documents the quarterly Gitea `NPM_TOKEN` rotation procedure with emergency triggers (maintainer offboarding, suspected runner compromise, audit-log anomaly) and a verify-on-pre-release-tag-push pattern that revokes the old token only after the new one succeeds. The bundle's hard gate is A9's signed-tag verify (#1299, already shipped) — that's the cryptographic anchor this layers on top of. A dedicated publish runner was scoped into A10 but deferred to operator scheduling. ADR at `.aiwg/architecture/adr-gitea-release-compensating-controls.md`.
- **Signed-tag verification gate on release-bearing workflows** (#1299 — Wave 3 of #1278). Every release-tag push must now cryptographically verify against a maintainer public key published in the repo before any publish/release-creation step runs. The gate is implemented as `tools/ci/verify-signed-tag.sh` and wired into `.gitea/workflows/npm-publish.yml` (both pre-release and stable publish jobs) and `.gitea/workflows/gitea-release.yml`. Supports both GPG (`.gitea/keys/maintainers.asc`) and SSH allowed-signers (`.gitea/allowed_signers`) — operator picks; both can co-exist. Closes scenario S2 (workflow injection) and provides the cryptographic anchor that #1286 (A10 — compensating controls) and #1283 (A5 — trusted publishing) build on in Wave 4. Operator-side setup (key generation + publication + first signed-tag verification end-to-end) is documented in `docs/contributing/versioning.md` and tracked as the remaining open item on #1299 until the first signed-tag release lands. ADR at `.aiwg/architecture/adr-signed-tag-verify.md`. Historical tags (`v2026.5.2` and earlier) are not retroactively signed — the gate is forward-going only.
- **Dependency source policy lints unexpected git/tarball/exotic deps** (#1300 — Wave 2 of #1278). New CI step (`npm run lint:dep-sources`, wired into `.gitea/workflows/ci.yml` after `npm ci`) scans `package.json` (direct + dev + optional + peer deps) and `package-lock.json` (transitive `resolved` URLs) for six forbidden source patterns — `git+*`, `git://`, `github:owner/repo`, `file:`, `link:`, and non-registry tarball URLs — and fails the build on any match unless the source is on an explicit committed allowlist at `ci/dep-source-allowlist.yaml`. Closes the Mini Shai-Hulud dep-injection vector (control C22, threat-model scenario S5 dep-injection variant) where a single `optionalDependencies` `git+` entry triggers arbitrary `prepare`-script execution at install time with secrets in scope. Implementation is a 250-line standalone Node script (`tools/lint/dep-source.mjs`) with one dep — adding a third-party validator framework to a control whose purpose is reducing dep surface would be self-defeating. Initial allowlist is empty (the survey at implementation time confirmed AIWG has zero exotic dep sources). ADR at `.aiwg/architecture/adr-dep-source-policy.md`; contributor doc at `docs/contributing/dependency-sources.md`. If/when #1301 (A21 pnpm spike) lands, the lockfile scan re-points at `pnpm-lock.yaml` and the lint stays in place as defense-in-depth alongside pnpm's native `blockExoticSubdeps`.
- **Pinned CI containers and actions by immutable digest/SHA** (#1281, #1282 — Wave 2 of #1278). Every `container:` and `uses:` reference in `.gitea/workflows/` now uses `@sha256:<digest>` or `@<40-char-commit-SHA>` with a trailing version comment, eliminating the tag-repointing attack surface (audit findings F3 + F5; threat-model scenario S5 — builder image hijack / action-repo compromise → CI RCE with secrets in scope). Pin manifest at `ci/digests.txt` tracks resolved version, pin date, and update rationale per row; policy + bump procedure documented at `.gitea/workflows/README.md`. Current pins: `node:20@sha256:8f693eaa…` (resolves to 20.20.2), `actions/checkout@34e11487…` (v4.3.1), `actions/upload-artifact@ea165f8d…` (v4.6.2). Closes the `dev-idempotent-builds.md` rule 2 + rule 4 violations.
- **Removed `scripts.postinstall` lifecycle hook from `package.json`** (#1279). The postinstall script body was benign — it printed PATH-setup guidance after `npm install -g aiwg` — but the _capability_ is the highest-residual-risk supply-chain primitive in the audit (finding F1, threat scenario S3, Aikido report 2026-05-12). Had AIWG ever been compromised, the hook would have executed arbitrary attacker code on every install machine before any operator interaction, matching the worm-propagation profile that Shai-Hulud used in March 2026. `bin/postinstall.mjs` has been deleted from the published tarball. The PATH-guidance UX migrated to two surfaces: `aiwg doctor` now runs a PATH sub-step on every invocation and prints the same shell-specific `export PATH` guidance when the binary isn't reachable, and `README.md` gains an "Installation Troubleshooting" section near the top documenting `which aiwg`, the `npm config get prefix` line, and the `npx aiwg` fallback. ADR at `.aiwg/architecture/adr-postinstall-removal.md`.
- **Added `SECURITY.md`** with a documented private reporting channel (`security@integrolabs.net`), Gitea-advisory fallback, response SLA (24h ack / 7d assessment / 90d coordinated disclosure), in-scope / out-of-scope clarification, and safe-harbor language for good-faith researchers. Closes a long-standing operational gap surfaced by the May 2026 Mini Shai-Hulud supply-chain hardening audit (#1285). The project-scoped PGP/age key is queued for follow-up — until it's published under `.github/keys/`, reports are accepted in plain text from a maintainer-controlled address that can negotiate encrypted follow-up.
- **Removed `continue-on-error: true` from stable-publish test step** (#1280). Test failures now block stable publish — previously a regression that broke tests would still ship to npmjs.org. Surfaced a real CLI cold-start drift (`aiwg --version` 134ms → 245ms isolated since 2026-04-22) which has been the masked failure under the now-removed suppression; perf budgets in `test/integration/cli-perf.test.ts` raised to accommodate parallel-load measurements (`--version` 150→800ms, `help` 300→750ms) with #1302 tracking the underlying optimization work.
- **Removed `GT_ACCESS_TOKEN`-in-URL antipattern from `docsite-build.yml` and `docsite-deploy.yml`** (#1284). The previous `git clone https://token:${GT_ACCESS_TOKEN}@...` pattern exposed the token in process arguments visible to `ps`, core dumps, and error output. Replaced with the credential-helper pattern — token lives in a transient `mktemp` file (mode 600, `trap`-cleaned on exit) consumed by `git credential.helper=store`. Added defense-in-depth: `docsite-build.yml` skips the dbbuilder clone for fork-PR events, since Gitea's secret-exposure semantics for fork pull_requests are version-dependent and not currently verified for the running instance (#1289 / A14 will close that question).

## [2026.5.2] - 2026-05-11 — Tester-report sweep, kernel issue/PR skills, config-driven release flow

A multi-commit fix sweep driven by an external tester report (sebuh-infsol via jmagly/aiwg#108–#112). What landed: every CLI bug the tester surfaced is fixed; the discovery-kernel surface now has doctor checks; issue/PR filing guidance is both in `docs/` for humans and in always-loaded kernel skills for agents; the release process itself is now config-driven via `.aiwg/release.config` and the `flow-release` skill.

### Highlights

| What changed                                | Why you care                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`aiwg steward` works end-to-end**         | Both the path resolution bug (#1261) and the schema mismatch (#1262) are fixed. Capability routing is finally usable.                                                                                                                                                                                          |
| **Kernel skills get Claude command stubs**  | `/aiwg-refresh`, `/aiwg-regenerate`, `/aiwg-doctor`, `/aiwg-status`, `/aiwg-help` deploy as `.claude/commands/` entries (#1263). The slash-form is now deterministic instead of churning through agent dialog.                                                                                                 |
| **`aiwg regenerate` is a real CLI command** | Context-only regen of `AIWG.md` + `AGENTS.md` without redeploying frameworks. Faster than `aiwg refresh` when you just need to fix context drift (#1266).                                                                                                                                                      |
| **`aiwg-issue` + `aiwg-pr` kernel skills**  | Filing guidance is always-loaded in your agent context. Templates land in `.gitea/ISSUE_TEMPLATE/` + `.github/ISSUE_TEMPLATE/`. (#1269)                                                                                                                                                                        |
| **`flow-release` orchestration**            | Config-driven release flow consumes `.aiwg/release.config`. Six gates: build/test, CI green, doc-sync, CHANGELOG, README freshness, tag/push, post-release. AIWG itself dogfoods this on 2026.5.2.                                                                                                             |
| **Doctor discovery-availability gate**      | `aiwg doctor` now smoke-probes `discover`, `show`, `index`, `runtime-info` and warns when any is broken (#1264(g)).                                                                                                                                                                                            |
| **Six other CLI fixes**                     | `runtime-info --discover` ENOENT, `aiwg new --help` no longer scaffolds as a side effect, `aiwg catalog` JSON files now ship in `dist/`, three import-path fixes across `workspace-migrate`/`optimize-prompt`/`diversify-content`, doctor doesn't recommend the unimplemented `install-skill-seekers` (#1264). |

### Added

- **`src/cli/handlers/regenerate.ts`** — new CLI handler. `aiwg regenerate [--provider <name>] [--dry-run] [--force] [--no-aiwg-md] [--no-agents-md]`. Invokes the canonical context pipeline (`src/smiths/context-pipeline/`) without redeploying frameworks. Registered in `handlers/index.ts` and the command extension catalog.
- **`agentic/code/addons/aiwg-utils/skills/aiwg-issue/SKILL.md`** — kernel skill for filing issues. Covers template selection, environment capture, duplicate detection, the cross-tracker import flow, and anti-patterns.
- **`agentic/code/addons/aiwg-utils/skills/aiwg-pr/SKILL.md`** — kernel skill for opening PRs. Covers delivery-policy compliance (direct vs feature-branch vs pr-required), the no-attribution rule, the verification gate, CI-green-before-done.
- **`agentic/code/addons/aiwg-utils/skills/steward-prep-delivery/`** — non-kernel skill plus `find-duplicates.sh` helper that searches the AIWG capability index AND the configured Gitea tracker for likely duplicates before filing.
- **`agentic/code/frameworks/sdlc-complete/skills/flow-release/SKILL.md`** — config-driven release orchestration skill. Reads `.aiwg/release.config` and walks gates in order with hard-stop semantics. Owned by the Deployment Manager agent.
- **`agentic/code/frameworks/sdlc-complete/schemas/flows/release-config.yaml`** — JSON Schema for `release.config`. Six gate shapes: steps, invoke_skill, tracker, artifacts, review_diff, actions.
- **`.aiwg/release.config`** — AIWG's own release rules. Seven gates: local-build-test, ci-green, doc-sync, changelog-and-announcement, readme-freshness, release, post-release.
- **`.gitea/ISSUE_TEMPLATE/{bug-report,feature-request,tester-report,imported-report}.md`** and **`.gitea/pull_request_template.md`** — Gitea-native templates with delivery-policy and no-attribution callouts. Mirrored to `.github/` for the public mirror.
- **`docs/contributing/filing-issues.md`** and **`docs/contributing/filing-pull-requests.md`** — human-readable guides matching the kernel skills.
- **`src/cli/find-package-root.ts`** — shared helper that walks up to AIWG's `package.json`, fixing path resolution in `steward.ts` and `providers/capability-matrix.ts` regardless of compiled vs source layout (#1261).
- **`agentic/code/addons/aiwg-utils/skills/aiwg-refresh/run.sh`** and **`aiwg-regenerate/run.sh`** — script entrypoints for kernel skills, with matching `script:` frontmatter blocks. `aiwg run skill aiwg-refresh -- <flags>` now works deterministically across platforms.
- **Discovery-availability doctor checks** — four new probes in `tools/cli/doctor.mjs` for `discover`, `show`, `index`, `runtime-info` (#1264(g)).
- **`.aiwg/aiwg.config` `delivery` block** is now read by `flow-release` to determine commit pattern (existing semantics, now documented in `aiwg-pr` skill body).

### Changed

- **`src/cli/handlers/steward.ts`** — rewrote to import canonical types from `src/providers/capability-matrix.ts` and render the actual `native_features` + `emulation` YAML schema. Feature names accept hyphenated and underscored forms (#1262).
- **`src/providers/capability-matrix.ts`** — path resolver now uses `findPackageRoot()` instead of a fixed-depth `..` walk (#1261).
- **`src/cli/handlers/use.ts`** — extended the Claude command translation pass to deploy kernel-skill stubs for `aiwg-issue`, `aiwg-pr`, and the existing kernel set (#1263).
- **`src/smiths/context-pipeline/aiwg-md.ts`** — strips `@AIWG.md` self-include directives when copying CLAUDE.md → AIWG.md. AIWG.md is the destination of that include; the directive must not survive as a self-reference (#1268). Test updated in lockstep.
- **`src/smiths/toolsmith/runtime-discovery.mjs`** — `#writeCatalog` now `mkdir -p`s the parent dir before writing `runtime.json`. Fixes the ENOENT on a fresh project (#1264(b)).
- **`tools/cli/doctor.mjs`** — replaced the `aiwg install-skill-seekers` recommendation (command never existed) with a pointer to the `skill-factory` addon. Underlying integration is intact via the `doc-intelligence` + `skill-factory` addons from `dca02db1` (#1270 audit closed as not-a-regression).
- **`tools/cli/workspace-migrate.mjs`**, **`tools/cli/optimize-prompt.mjs`**, **`tools/cli/diversify-content.mjs`** — fixed `dist/plugin/` and `dist/writing/` import paths to use `dist/src/plugin/` and `dist/src/writing/` per tsc's `rootDir=.` layout (#1264(e)).
- **`tools/install/new-project.mjs`** — `aiwg new <name> --help` is now side-effect-free; previously scaffolded a project as a side effect of help probing (#1264(f)).
- **`package.json`** build script — `build:copy-mjs` now copies `.json` files too, so `aiwg catalog` data ships in `dist/` (#1264(d)).
- **`agentic/code/addons/aiwg-utils/skills/aiwg-refresh/SKILL.md`** and **`aiwg-regenerate/SKILL.md`** — added `script:` frontmatter and a guardrail directive instructing agent-mediated invocations to defer to the deterministic CLI rather than running multi-step probes.
- **`agentic/code/addons/aiwg-utils/skills/aiwg-utils-quickref/SKILL.md`** — kernel-skill list updated to include `aiwg-issue`, `aiwg-pr`, `aiwg-regenerate`.
- **`agentic/code/frameworks/sdlc-complete/agents/deployment-manager.md`** — surfaces `flow-release` as the primary release skill ahead of the broader deployment-readiness procedure.
- **`CLAUDE.md`** — CLI command count corrected (~85 → ~94); self-maintenance kernel-skill count corrected (6 → 9); Release Checklist now points at `flow-release` as the canonical driver.
- **`CONTRIBUTING.md`** — links to the new `docs/contributing/filing-issues.md` and `filing-pull-requests.md` guides.

### Fixed

See "Highlights" above. Eight discrete bugs from the tester report; all fixed with regression tests where applicable.

### Closed

- **#1261** AIWG_ROOT path resolution
- **#1262** steward capability matrix schema mismatch
- **#1263** kernel skills lack Claude command stubs
- **#1264** discovery / runtime-info / install-skill-seekers / catalog / migrate-workspace / aiwg-new sub-bugs (sub-item (g) doctor-invariant moved to a follow-up; #1271 tracks the deferred AIWG.md template-selection audit)
- **#1265** imported steward report — closed as duplicate of #1261 + #1262
- **#1266** aiwg-regenerate CLI subcommand + script entrypoint
- **#1267** interactive /aiwg-refresh churn
- **#1268** AIWG.md self-reference (deferred template-selection half tracked in #1271)
- **#1269** PR + Issue templates and contributor guidance
- **#1270** Skill Seekers regression — closed as not-a-regression (integration is intact as `doc-intelligence` + `skill-factory` addons)

Imported from `jmagly/aiwg`: #108, #109, #110, #111, #112 — all closed on the source tracker with thank-you comments to `@sebuh-infsol`.

[2026.5.2]: https://git.integrolabs.net/roctinam/aiwg/compare/v2026.5.1...v2026.5.2

## [2026.5.1] - 2026-05-11 — Hotfix: `aiwg doctor` cannot find `src/channel/manager.mjs` on installed users

A user-reported bug landed within hours of 2026.5.0 cutting: `aiwg --version` and `aiwg --help` worked, but `aiwg doctor` failed on a fresh `npm install -g aiwg` with `Cannot find module 'src/channel/manager.mjs'`. Root cause: three scripts under `tools/cli/` imported from `../../src/channel/manager.mjs` (the source tree), but the npm package only ships `dist/`, not `src/`. Local dev worked because both directories existed; npm-installed users only had `dist/`.

### Fixed

- **`tools/cli/doctor.mjs`** — import changed from `../../src/channel/manager.mjs` → `../../dist/src/channel/manager.mjs` with a comment explaining the npm-package layout. `aiwg doctor` now works on npm-installed AIWG.
- **`tools/cli/version.mjs`** — same fix. (Not user-facing for `aiwg --version` because that path is special-cased in `bin/aiwg.mjs`, but `aiwg sync` invokes this script.)
- **`tools/cli/update.mjs`** — same fix.
- **`tools/cli/validate-writing.mjs`** — replaced the `NODE_ENV === 'production'` gate (which didn't fire on `npm install -g aiwg` because NODE_ENV isn't set) with an `existsSync(distPath)` check that prefers `dist/` when available and falls back to `src/` for dev. Same class of bug as the three above.

### Audit

Other `tools/` scripts that import from `src/` were audited; the following already have correct fallback logic and were not affected:

- `tools/writing/writing-validator.mjs` — try/catch fallback dist → src
- `tools/plugin/plugin-installer-cli.mjs`, `plugin-uninstaller-cli.mjs`, `plugin-status-cli.mjs` — `existsSync(distPath)` || `srcPath`
- `tools/writing/expand-patterns.mjs` — dev-only script not invoked by the CLI

A `_resolve-impl.mjs` shared helper to standardize this resolution across all `tools/` scripts is queued as a follow-up.

## [2026.5.0] - 2026-05-11 — "Project-Local + Kernel-Pivot Maturity"

The 2026.5.0 stable tag. The 2026.4.0 stable tag was never cut — the rc series stopped at `v2026.4.0-rc.33` and rolled forward to `v2026.5.0-rc.1`. Everything from both rc lines, plus the 41 rc cuts of the 2026.5.0 series, is folded into 2026.5.0 stable. There is no `v2026.4.0` git tag and `npm install aiwg@2026.4.0` will not resolve.

### Highlights

| What changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Why you care                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Discover-first protocol enforcement** (#1249) — Rule 1.5 in `skill-discovery.md` mandates `aiwg discover` BEFORE filesystem search for any AIWG-keyword query. Top-banner Discover-First Protocol on every provider's deployed `RULES-INDEX.md`. All 9 framework quickref descriptions rewritten with explicit `AUTO-INVOKE when user mentions: <triggers>` phrasing. `aiwg-finder` subagent documented as preferred routing when delegation is available.                                                                                                                                                                                   | The discoverability system stops being an "available option" agents skip in favor of fast grep. Driven by real Factory-droid user feedback.                                                                                                                                                                                                                                                            |
| **Hermes integration audit complete** (#1239-#1244, source-verified against Hermes Agent v0.4.0+ at HEAD) — AGENTS.md → 579-byte thin pointer (down from 30 KB+), `.hermes.md` twin gets MCP-specific suffix, `aiwg-orchestrate` skill auto-installs on first deploy, `hermes mcp add` (not `install`), first-match-wins context loading documented, `/reload-skills` / `/reload-mcp` slash commands replace restart guidance, 20K-char `CONTEXT_FILE_MAX_CHARS` cap surfaced. Hermes Capabilities Reference catalogs `/kanban`, `/handoff`, ACP adapter, `/agents`, `/goal`, `/cron`, `/snapshot`, `/background`, gateway platforms, plugins. | Hermes users get an integration that actually matches the upstream code, with every claim citing a Hermes source file/line.                                                                                                                                                                                                                                                                            |
| **Per-platform session reload notice** (#1240) — Every `aiwg use` ends with a "Session reload required:" section naming action + rationale + symptom per provider. Steward agent's Post-Deploy Session Reload table covers all 10 platforms.                                                                                                                                                                                                                                                                                                                                                                                                   | The "Agent type 'X' not found" symptom when a session predates the deploy is now diagnosed at the source — no more chasing imaginary subagent-isolation bugs.                                                                                                                                                                                                                                          |
| **AGENTS.md becomes a thin pointer to AIWG.md** (#1239) — `buildAgentsMd` no longer inlines a 192-entry link-index of every deployed agent. Replaced with a 579-byte thin pointer that references AIWG.md and `aiwg discover` / `aiwg show`. Eliminates four warning classes across all 10 AGENTS.md providers.                                                                                                                                                                                                                                                                                                                                | Codex's 32 KB AGENTS.md cap stops being a constraint; auto-split and per-entry sanitizer warnings go to zero.                                                                                                                                                                                                                                                                                          |
| **`aiwg-regenerate` promoted to kernel skill** (#1245) — kernel set grows from 9 to 10 self-maintenance ops. Natural-language invocation works for "regenerate my CLAUDE.md" without `aiwg discover` round-trip.                                                                                                                                                                                                                                                                                                                                                                                                                               | Operational maintenance task gets first-class always-loaded surface, matching the precedent set for `steward`, `aiwg-doctor`, `aiwg-refresh`, etc.                                                                                                                                                                                                                                                     |
| **Publish pipeline fixes** (#1246, #1247) — `.gitea/workflows/gitea-release.yml` rewritten with `jq -n` JSON construction + explicit HTTP-code handling (replaces a silently-failing inline-escaped curl that hadn't created a Gitea Release object since rc.27). `.gitea/workflows/npm-publish.yml` gets `set -o pipefail` + `defaults.run.shell: bash` + refined error-pattern allowlist (replaces a silently-failing pipeline that hadn't pushed to npmjs.org since rc.27). Operator's `NPMJS_TOKEN` rotation closed the loop.                                                                                                              | Every future rc tag actually creates a Gitea Release and publishes to public npmjs.org. CI no longer reports green for silent failures.                                                                                                                                                                                                                                                                |
| **Architecture overview docs with 8 mermaid diagrams** (#1248) — new canonical `docs/architecture-overview.md` (visual entry point), cross-referenced from `docs/how-it-works.md`, `docs/discovery-and-kernel-skills.md`, `docs/integrations/hermes-quickstart.md`, and README. Image placeholders at `docs/architecture-overview/images/` ready for polished Gemini-generated illustrations (three prompt-set aesthetics: illustrated computing iconography, monospace/terminal, editorial).                                                                                                                                                  | Visual mental model for AIWG's architecture, deploy flow, kernel-vs-standard model, and discovery system finally exists in the docs.                                                                                                                                                                                                                                                                   |
| **Index includes `agentic/code/extensions` + nearest-ancestor type detection** (#1221) — `aiwg discover` and `aiwg show` now surface skills/rules/templates from `agentic/code/extensions/{sys,net,it,sec,stream,dev}` alongside frameworks and addons. `inferType()` reclassified ~380 mistyped artifacts (templates 27→393, +14 commands, +9 hooks, +6 behaviors). Top-level `agentic/code/behaviors/` added to scanDirs.                                                                                                                                                                                                                    | Discovery is honest about what exists. Templates, behaviors, hooks, and the elaboration-stage docs in research-complete are no longer silent `document` entries.                                                                                                                                                                                                                                       |
| **`aiwg use all` deploys frameworks + addons + extensions** (#1222) — extensions are deployed alongside addons; single-extension installs work via `aiwg use <name>`; advisory and unknown-target text honestly describe what `all` does.                                                                                                                                                                                                                                                                                                                                                                                                      | Operators get every capability bundle the corpus ships, not just frameworks + addons.                                                                                                                                                                                                                                                                                                                  |
| **`aiwg discover` / `aiwg show` UX hints on empty results** (#1221) — JSON envelope includes a `hint` field when the framework index is missing or the phrase scores nothing; `aiwg show` falls back to a corpus scan with an "uninstalled" banner.                                                                                                                                                                                                                                                                                                                                                                                            | Agents stop concluding "AIWG doesn't have a skill for that" when the real problem is an unbuilt index.                                                                                                                                                                                                                                                                                                 |
| **Test cleanup: ralph→agent-loop module-resolution drift** (#1210) — 2 stranded vitest `.mjs` files renamed to `.ts` (28 tests now run under `npm test`); `npm run test:node` runs the 14 node:test files in `tools/ralph-external/` and `test/unit/ralph/`.                                                                                                                                                                                                                                                                                                                                                                                   | `npx vitest run` no longer trips on misplaced `.mjs` files. Test runners are explicit and contributor-discoverable.                                                                                                                                                                                                                                                                                    |
| **4 colliding agent renames at framework source** (#1211) — forensics+research `acquisition-agent`, ops `deployment-manager`, marketing `project-manager`, media-curator `quality-assessor` — renamed with framework prefixes; SDLC keeps the canonical names. Cross-references, manifests, READMEs, plugin packager output all updated.                                                                                                                                                                                                                                                                                                       | Operators with multiple frameworks installed no longer hit "first-installed wins" silent muting. Both forks of `acquisition-agent` coexist.                                                                                                                                                                                                                                                            |
| **Sandbox tab tmux cheatsheet** (#1166) — collapsible cheatsheet panel in the `aiwg serve` Sandbox tab's PaneStack with localStorage-persisted toggle. Detach row visually highlighted.                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Operators dropped into a tmux session via the sandbox attach flow stop reaching for Ctrl-C when they want to detach.                                                                                                                                                                                                                                                                                   |
| **Cross-provider parity Phase 2 verifications** (#1089, #1159, #1160, #1162, #1163, #1164) — Cursor/Copilot/Warp/Windsurf user-scope deploys documented as **Non-applicable** (in-app settings or cloud-sync mechanisms, not filesystem discovery); Factory verified inline.                                                                                                                                                                                                                                                                                                                                                                   | Operators get clear disposition per provider: harmless mirror at the documented paths but use the provider-native customization mechanism for cross-project work.                                                                                                                                                                                                                                      |
| **3 closed sweeps: skill listing budget, no-copy standard skills, v2026.4.0 release gap** (#1147, #1217, #1142) — kernel pivot resolved the 425-truncation budget issue (`aiwg doctor` now reports 0.10× budget); no-copy default verified; CHANGELOG honest about 2026.4.0 never cutting as stable.                                                                                                                                                                                                                                                                                                                                           | Loose ends from the kernel-pivot epic tied off.                                                                                                                                                                                                                                                                                                                                                        |
| **Claude Code plugin parity for all 8 frameworks** (#1152) — 6 new plugins: `forensics`, `security-engineering`, `research`, `media-curator`, `ops`, `knowledge-base`. Marketplace grew from 7 to 13.                                                                                                                                                                                                                                                                                                                                                                                                                                          | Every framework now installs via `/plugin install <name>@aiwg`, not just `sdlc` and `marketing`. Closes the framework→plugin distribution gap.                                                                                                                                                                                                                                                         |
| **Project-local artifact lifecycle (epic #1033)** — full `new-bundle` → `use` → `doctor` → `remove` → `promote` chain                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Customize AIWG per project without forking. Bundles graduate to upstream by hash-verified copy (no rewrite) thanks to the identical-form portability invariant ([ADR #1038](.aiwg/architecture/adr-identical-form-portability.md)).                                                                                                                                                                    |
| **`aiwg new-bundle` scaffolding** (#1050)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | One command produces a valid manifest + starter artifact + README under `.aiwg/{type}/{name}/`. Aliases: `new-extension`, `new-addon`, `new-framework`, `new-plugin`.                                                                                                                                                                                                                                  |
| **`aiwg promote` graduation** (#1037)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Move a project-local bundle to upstream or a private corpus path. SHA-256 verified copy with rollback on mismatch. `--dry-run`, `--cleanup`, `--force`.                                                                                                                                                                                                                                                |
| **`aiwg remove` is project-local-aware** (#1037)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Reverts deployed files using artifact-hash detection (pristine / mutated / missing / replaced). Source under `.aiwg/<type>/<name>/` is **never** deleted — `--force` only overrides the case-2 mutation prompt.                                                                                                                                                                                        |
| **`aiwg doctor --project-local`** (#1037)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Per-type counts, validation errors, shadows (informational vs blocking), drift detection, provider deployment matrix.                                                                                                                                                                                                                                                                                  |
| **Activity log for project-local lifecycle** (#1037)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 12 design events emitted across deploy/shadow/remove/promote paths to `.aiwg/activity.log` for post-hoc audit.                                                                                                                                                                                                                                                                                         |
| **Comprehensive customization docs** (#1051, #1052)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | New Path A/B/C structure (project-local / fork / corpus), quickstart, lifecycle reference, troubleshooting, from-fork migration, type disambiguation. Old `.aiwg/.project/` docs replaced with redirects.                                                                                                                                                                                              |
| **Corpus architecture & `@$AIWG_ROOT/`**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Skills link into the corpus rather than restating it. Token resolves correctly in dev, npm, and custom installs. 1,400+ broken refs fixed.                                                                                                                                                                                                                                                             |
| **Composite skills**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Thin skills = links + minimal framing. Agent follows refs as deep as the task requires. Context efficiency by design.                                                                                                                                                                                                                                                                                  |
| **aiwg-dev addon**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `link-check`, `validate-component`, `dev-doctor` section 4, and `devkit-*` scaffolding skills.                                                                                                                                                                                                                                                                                                         |
| **Skills as canonical type**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | SKILL.md is the source. Commands generated at deploy time. `aiwg add-command` deprecated.                                                                                                                                                                                                                                                                                                              |
| **Daemon — fully operational**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Web UI, YAML profiles, scheduled tasks, Telegram multi-room, autonomous engine, cross-session memory, Docker.                                                                                                                                                                                                                                                                                          |
| **Mission Control**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Parallel agent loops as background missions with live dashboard.                                                                                                                                                                                                                                                                                                                                       |
| **Behaviors — 5th artifact type**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Subscribe to system events, react automatically. Deployed to OpenClaw.                                                                                                                                                                                                                                                                                                                                 |
| **Provider-watcher**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Scheduled provider update detection with automatic PR creation.                                                                                                                                                                                                                                                                                                                                        |
| **SOUL.md agent identity**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Persistent character for agents: worldview, opinions, reasoning traits.                                                                                                                                                                                                                                                                                                                                |
| **Remote install system**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Install frameworks without cloning the repo.                                                                                                                                                                                                                                                                                                                                                           |
| **Project-level `aiwg.config`**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Per-project provider registry, deployment manifest, run scripts.                                                                                                                                                                                                                                                                                                                                       |
| **`aiwg sync`**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Update + redeploy + health check in one command.                                                                                                                                                                                                                                                                                                                                                       |
| **OpenClaw (10th platform)**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | First with native behaviors support.                                                                                                                                                                                                                                                                                                                                                                   |
| **Hermes as first-class platform**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Full deployment target, 96 skills, token-optimized templates.                                                                                                                                                                                                                                                                                                                                          |
| **Copilot & Windsurf overhauls**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Copilot: `.agent.md`/`.prompt.md`/`.instructions.md`. Windsurf: `.windsurf/rules/` with `trigger: always_on`.                                                                                                                                                                                                                                                                                          |
| **ops-complete framework**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | YAML-native ops framework with `sys`, `it`, `dev`, `stream` extensions.                                                                                                                                                                                                                                                                                                                                |
| **RLM enhancements**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `quality_gate`, `preferred_model`, `chunking_strategy`, `batch_size`. Three new examples.                                                                                                                                                                                                                                                                                                              |
| **Composable RULES-INDEX**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Components own their rules indexes. CLI assembles at deploy time.                                                                                                                                                                                                                                                                                                                                      |
| **15-article getting-started series**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Scenario-based guides in user vocabulary.                                                                                                                                                                                                                                                                                                                                                              |
| **aiwg-guide contextual help skill**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Auto-activates when users ask how to use AIWG.                                                                                                                                                                                                                                                                                                                                                         |
| **AIWG.md hook file**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | AIWG context decoupled from CLAUDE.md. Toggleable without reinstalling.                                                                                                                                                                                                                                                                                                                                |
| **CLI UI modernization**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Shared display module, brand mark `◆`, quiet/JSON mode. Consistent across all 53 commands.                                                                                                                                                                                                                                                                                                             |
| **Quality & metrics modules**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Token tracking, budget management, quality scoring, A/B feedback testing — 4 modules, full unit test coverage.                                                                                                                                                                                                                                                                                         |
| **Model evaluation suite**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Evaluate local/cloud models across 6 dimensions. Backed by `@matric/eval-client`.                                                                                                                                                                                                                                                                                                                      |
| **`aiwg ralph --attach` / `ralph-attach`**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Stay attached to or re-attach to any running agent loop's output from any terminal.                                                                                                                                                                                                                                                                                                                    |
| **MCP sidecar docs (all 8 providers)**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Full integration guides, minimal + full config templates, quickstart sections for every provider.                                                                                                                                                                                                                                                                                                      |
| **VS Code extension**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `@aiwg` Copilot chat participant, MCP auto-config, status bar, sidebar tree. Phase 1 + 2. (#623)                                                                                                                                                                                                                                                                                                       |
| **Daemon platform tiers**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Tier 1 (native headless), Tier 2 (PTY adapter), Tier 3 (unsupported). In capability matrix.                                                                                                                                                                                                                                                                                                            |
| **PTY adapter**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `aiwg daemon pty start/list/stop` — bridge Tier 1 TUIs over pseudo-terminal. `node-pty` optional. (#656)                                                                                                                                                                                                                                                                                               |
| **Contract syntax for skills**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `requires:`/`ensures:`/`errors:`/`invariants:` + `contract-manifest` + `contract-validate`. (#644)                                                                                                                                                                                                                                                                                                     |
| **`issue-planner` + `induct-research` skills**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Research-grounded backlog generation. Human approval gate. Research routing to Gitea/GitHub/Jira.                                                                                                                                                                                                                                                                                                      |
| **`human-authorization` rule**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Recommendation ≠ authorization. Agents confirm before high-stakes implied actions. HIGH. (#655)                                                                                                                                                                                                                                                                                                        |
| **5 OpenProse antipattern rules**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `god-session`, `vague-discretion`, `context-bloat`, `parallel-then-synthesize`, `implicit-dependencies`. aiwg-utils: 7 → 13 rules. (#648)                                                                                                                                                                                                                                                              |
| **prose-integration addon complete**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `prose-detect` + `prose-install` + `prose-resolution`. 7-skill count. Centralized detection. (#649)                                                                                                                                                                                                                                                                                                    |
| **`[all]` platforms token**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `platforms: [all]` replaced at deploy time. No more hardcoded provider lists. (#651–#653)                                                                                                                                                                                                                                                                                                              |
| **agentic-installer addon**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `setup.aiwg.io/v1` SetupManifest YAML language. Script-first installation: 11 cross-platform templates, 3 skills, 1 agent, 2 rules. (#663–#667)                                                                                                                                                                                                                                                        |
| **`aiwg-ci-safety` rule (aiwg-dev)**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Agents may not touch `.gitea/workflows/` without human authorization. CI templates for users live in `agentic/code/frameworks/*/ci/`, never in forge dirs. HIGH.                                                                                                                                                                                                                                       |
| **Skill namespace strategy**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `aiwg-{name}` slug prefix + `aiwg/` subdirectory + `namespace: aiwg` frontmatter — three-layer collision prevention. Collision detection in `use`, `doctor`, `validate-metadata`. All 10 platforms covered.                                                                                                                                                                                            |
| **`aiwg serve`**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Local HTTP server for the AIWG web dashboard. WebSocket PTY bridge streams live terminal output directly to the browser.                                                                                                                                                                                                                                                                               |
| **Mission Control Web UI**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | React app with xterm.js terminal viewer, telemetry dashboard, and fortemi-react panel.                                                                                                                                                                                                                                                                                                                 |
| **Artifact index: typed edges & filename-metadata**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Cross-graph set queries (`union`/`intersection`/`difference`), citation sidecar parser, typed edge extraction. Filename-metadata node strategy derives metadata from filename regex without reading file content.                                                                                                                                                                                      |
| **`no-time-estimates` rule**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Agent-oriented estimation: scope count, agent count, parallelism map, pass estimate. No wall-clock figures. HIGH.                                                                                                                                                                                                                                                                                      |
| **Graph backends guide**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Documentation for pluggable graph storage backends in `docs/development/`.                                                                                                                                                                                                                                                                                                                             |
| **Specification-complete layer (Layer 3 + 4)**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Elaboration now produces behavioral specs (sequence diagrams, state machines, decision tables, interface contracts) and pseudo-code specs — making construction-phase code generation a translation task, not a design task. 6 new templates, deepened gate criteria, new `/flow-use-case-realization` orchestration, 6-layer traceability enforcement.                                                |
| **Semantic memory kernel**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | New `semantic-memory` addon (`core: true, autoInstall: true`) with 5 kernel skills (`memory-ingest`, `memory-lint`, `memory-query-capture`, `memory-log-append`, `memory-log-render`) and a JSON Lines event schema. Any consumer declaring a `memory.topology` contract gets durable ingest/lint/log/query-capture for free. Replaces domain-scoped implementations across 4 frameworks. Per ADR-021. |
| **`MemoryTopology` contract**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | New `memory.topology` field in `manifest.json` with TypeScript types in `src/extensions/types.ts`. Four `crossRefStyle` values supported: `at-mention`, `wikilink`, `markdown-link`, `yaml-ref`. Declared in sdlc-complete, research-complete, forensics-complete, media-curator. Validated by `aiwg doctor`.                                                                                          |
| **Kernel delegation pattern**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Five existing skills (`induct-research`, `intake-from-codebase`, `workspace-health`, `corpus-health`, `cleanup-audit`) now delegate mechanical work to `memory-ingest`/`memory-lint`. No UX change; adds provenance logging, contradiction detection, graph-native cross-references. Per ADR-021 D5.                                                                                                   |
| **`llm-wiki` addon**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Thin topology on top of the semantic memory kernel. 5 page templates (book-companion, personal, research-deep-dive, business-team, generic), Obsidian integration docs, `crossRefStyle: wikilink`. Pick a profile during `aiwg use llm-wiki` via interactive picker or `--profile <name>`.                                                                                                             |
| **`aiwg doctor` topology validation**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | New `MetadataValidator.validateMemoryTopology()` method validates 6 required fields, `crossRefStyle` enum, `.aiwg/` namespace convention, `derivedPages` shape, and array types for `lintRules`/`ingestRequires`. Flags common addon-author mistakes before deploy.                                                                                                                                    |
| **Training framework → marketplace plugin**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | The `training-complete` framework moved out of main aiwg into a standalone repo at [`jmagly/aiwg-training`](https://github.com/jmagly/aiwg-training). Install via `/plugin install training@aiwg` or `aiwg use training`. Optional Python runtime (`aiwg-training` CLI) for batch operations — post-install hook prompts on Python 3.10+ detection. Main aiwg shrinks by ~20K lines.                   |
| **ADR-021 & ADR-022**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Two architectural decisions accepted: ADR-021 locks the semantic memory kernel architecture (6 decisions), ADR-022 locks the training framework architecture (10 decisions). Open questions resolved on both.                                                                                                                                                                                          |
| **`aiwg session`**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | One command launches a fully-prepared agentic session: version check, doctor, auto-repair, deployment verification, optional MCP injection, then provider launch or IDE instructions. Self-healing by default.                                                                                                                                                                                         |
| **`aiwg feedback`**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | File GitHub issues from the CLI without leaving the terminal. System context collected automatically. Routes through `gh` CLI → browser URL → stdout.                                                                                                                                                                                                                                                  |
| **`aiwg serve` WebSocket fix**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Sandbox connections were silently 404-ing. Fixed with native Node.js upgrade router + `ws` package. `ws` now auto-installs on first use.                                                                                                                                                                                                                                                               |
| **ADR template: 5 new sections**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Source verification & claim tracking, implementation sketch, concurrency/shared state model, testing strategy, multi-level Definition of Done.                                                                                                                                                                                                                                                         |

### Added

- **Kernel-dir pruning of legacy skill deploys** (steward audit follow-up). The kernel-pivot routing in rc.10 — rc.12 left pre-pivot standard skill directories sitting in the platform-native skills dir (`.claude/skills/` etc.) because the deployer never pruned them. Operators upgrading from rc.10 saw 400+ skills in `.claude/skills/` instead of the intended 9 kernel quickrefs, so the platform's skill-listing budget alarm stayed red. `deploySkillsWithKernelRouting()` now scans the kernel destination after deploying and removes any legacy skill directory whose name now belongs to the standard tier — user-authored skills with names not in either deploy list are preserved untouched. Live verification: `.claude/skills/` 402 → 10 entries; `aiwg doctor` Claude Code Skill Budget went from `EXCEEDS OVERRIDE 1.84×` to `OK 0.07×` (449 tokens vs 6,250 budget — 27× under).
- **Doctor budget check now reads the kernel tier**. `aiwg doctor` was checking `provider.paths.skills` (which since the kernel pivot routes to `<provider>/.aiwg/skills/`, the index-discoverable tier hidden from the platform) and reporting a budget overage that didn't reflect what the platform actually scans. Now reads `provider.kernelSkillsPath` first, falls back to `paths.skills` for providers that don't have a kernel split. All 9 provider modules export `kernelSkillsPath` from their default-export blocks (one provider was missing it from the default export — fixed).
- **Quickref skills standardized as discovery primers, not skill enumerations**. All 9 kernel quickrefs (`sdlc-quickref`, `aiwg-utils-quickref`, and the 7 framework-specific ones) rewritten to a consistent template:

  1. **Capability domains** — categorical buckets explaining the framework's surface
  2. **Curated discovery phrases** — pre-validated `aiwg discover "<phrase>"` commands per domain, each tested to surface the target skill in the top-3 ranked results (with example scores like `→ flow-deploy-to-production (score 0.51)`, `→ verify-citations (score 1.00)`)
  3. **Mental model + artifact directory layout**
  4. **Anti-pattern guard**: explicit "do not enumerate skills from memory; run `aiwg discover --type skill --limit 20 \"<area>\"` instead"

  This flips the quickrefs' role from skill-table reference to discovery primer. The agent learns which phrasings work — phrases curated and validated by AIWG maintainers, encoded directly into the kernel layer. Rather than enumerating ever-growing skill catalogs, the kernel teaches _how to find_ them. Phrases were validated against the live discovery scorer; failed phrases were iterated until they surface the correct top result, or omitted when the underlying skill needs richer trigger declarations downstream.

  Net effect: each quickref stays tight even as frameworks grow (no list maintenance), and discovery becomes habit rather than fallback. The pattern induces every agent loop through the index instead of going from memory.

- **`aiwg discover` promoted to a first-class top-level command**. Previously `aiwg index discover` (subcommand of `aiwg index`); the new surface is `aiwg discover "<phrase>" [--limit N] [--type skill,agent,...] [--json]`. Discovery is the operator surface for finding AIWG skills, agents, commands, and rules by capability — it leverages the artifact index machinery but exists as its own verb so agents don't conflate it with the project's general-purpose graph indices (project / codebase / framework / user-defined). Same scoring (4× trigger boost, 2× capability) and same JSON schema as before. The legacy `aiwg index discover` path still works; the kernel quickrefs and the `skill-discovery` rule have been updated to use `aiwg discover`.
- **Skill-only `.aiwg/` path move ported to all 9 remaining providers** (#1216). Kernel-vs-standard skill routing now applies uniformly across the AIWG fleet:

  | Provider       | Standard skills             | Kernel skills              |
  | -------------- | --------------------------- | -------------------------- |
  | Claude Code    | `.claude/.aiwg/skills/`     | `.claude/skills/`          |
  | Cursor         | `.cursor/.aiwg/skills/`     | `.cursor/skills/`          |
  | Factory AI     | `.factory/.aiwg/skills/`    | `.factory/skills/`         |
  | GitHub Copilot | `.github/.aiwg/skills/`     | `.github/skills/`          |
  | OpenCode       | `.opencode/.aiwg/skill/`    | `.opencode/skill/`         |
  | Warp           | `.warp/.aiwg/skills/`       | `.warp/skills/`            |
  | Windsurf       | `.windsurf/.aiwg/skills/`   | `.windsurf/skills/`        |
  | OpenClaw       | `~/.openclaw/.aiwg/skills/` | `~/.openclaw/skills/aiwg/` |
  | Hermes         | `~/.hermes/.aiwg/skills/`   | `~/.hermes/skills/`        |
  | Codex          | `.codex/.aiwg/skills/`      | `.codex/skills/`           |

  All 6 standard providers verified live: each ships **9 kernel skills + 391 standard skills** (vs the prior flat 400). OpenClaw's 150-skill hard cap is comfortably cleared regardless of how many frameworks are installed. New `deploySkillsWithKernelRouting()` helper in `base.mjs` factors the partition logic so each provider's `deploySkills` is now ~3 lines. PROVIDER_PATHS in `use.ts` and PROVIDER_DEPLOY_DIRS in `aiwg-config.ts` updated to mirror. 7 integration test files re-pointed at the new layout. Codex's home-dir script-delegated path (per #766) preserves its existing `~/.codex/skills/` deploy unchanged — kernel routing for that surface waits for #766.

- **`skill-discovery` HIGH framing rule** (#1215). Closes the kernel-pivot loop: tells agents that most AIWG skills are NOT in their context (they live at `<provider-dir>/.aiwg/skills/`, reachable only through the artifact index) and **mandates** an `aiwg index discover "<paraphrased need>"` query before declining "AIWG can't do that" or improvising a custom workflow. Names exceptions (user named a specific skill, capability is clearly out of scope, query already done in session) and requires the agent to surface the top match (or top-3) to the user so the discovery is auditable. Layers cleanly with `research-before-decision` (technical research) and `instruction-comprehension` (parsing the actual need). aiwg-utils rule count 19 → 20. Deploys via the standard rules-index pipeline.
- **Kernel quickrefs for the remaining 7 frameworks** (#1213). Each shipped framework now has a `kernel: true` directory skill: `forensics-quickref`, `research-quickref`, `media-curator-quickref`, `marketing-quickref`, `ops-quickref`, `security-engineering-quickref`, `knowledge-base-quickref`. Each lists the framework's high-traffic skills with one-liners, names the artifact-directory layout, sketches the workflow phase model, and ends with a "don't enumerate from memory — query the index" guard. Total kernel-resident skill count after this lands: **9** (8 framework quickrefs + `aiwg-utils-quickref`), well under OpenClaw's 150-skill floor and Claude Code's 25%-of-context budget regardless of how many frameworks are installed. Previously-flat 393-skill listing is now 9 visible kernel skills + 392 index-discoverable skills hidden under `.claude/.aiwg/skills/`.

  Side effects: `forensics-complete/manifest.json` `total_skills` bumped 19 → 20 (the new quickref counts in the framework's metadata). Use-handler's post-deploy `buildIndex` call now pre-flights for `agentic/code/frameworks/` existence so test fixtures and npm-install deploys (no source tree present) don't trip on the index-builder's hard-exit on missing scan dirs.

- **`aiwg index discover` capability-search subcommand** (#1214). Token-tight ranked lookup over the framework artifact index. Default surface targets AIWG kinds (`skill`/`agent`/`command`/`rule`); `--type` narrows it. Output names the top trigger phrase responsible for each match plus the entry's capability description. JSON mode (`--json`) emits a stable schema (path/type/title/score/triggers/capability/kernel) for programmatic agent consumption. Examples: `aiwg index discover "create intake"` → ranks the marketing intake variants and `intake-from-codebase`; `aiwg index discover "deploy production"` → ranks `flow-deploy-to-production` first (score 0.51).

  Wiring: `extractTriggers()` parses the `## Triggers` section into structured phrases; `extractCapability()` pulls the frontmatter `description` (falling back to the first body paragraph); both are filled in for skills/agents/commands/rules during `buildIndex`. `inferType()` now classifies these four AIWG kinds from source path layout, so artifacts under `agentic/code/{frameworks,addons}/<name>/{skills,agents,commands,rules}/` always land with the right type. The scorer adds a 4× weight on trigger phrase matches and 2× on capability matches; multi-token queries require ≥50% token overlap to surface partial matches (gibberish queries return zero results).

  `aiwg use` runs `buildIndex({ graph: 'framework' })` post-deploy as a best-effort rebuild so `discover` always queries fresh data without the operator running anything explicit. Pre-existing query/stats/deps subcommands unchanged. 10 new tests in `test/unit/artifacts/discover.test.ts`.

- **Kernel-skill routing & first two quickrefs** (epic [#1212](https://git.integrolabs.net/roctinam/aiwg/issues/1212)). Pivot from bulk skill deploy to kernel + index-driven discovery, side-stepping the agentic platforms' flat-namespace skill-listing budgets (Claude Code: 25% of context; OpenClaw: 150-skill hard cap; etc.). Skills now route to one of two destinations on `aiwg use --provider claude`:
  - **Standard skills** → `.claude/.aiwg/skills/` (sequestered, discoverable through the artifact index, not the platform's flat listing)
  - **Kernel skills** (`kernel: true` frontmatter) → `.claude/skills/` (platform-native, always-loaded). Reserved for the small set of always-on framing/reference skills.

  Two kernel quickrefs ship in this cut: `sdlc-quickref` (in `sdlc-complete`) and `aiwg-utils-quickref` (in `aiwg-utils` addon). Each acts as a directory + usage quick reference: lists the framework's most-reached-for skills with one-liners, points at the index for the rest, includes anti-pattern guards against enumerating from memory. Remaining 7 framework quickrefs tracked as #1213; `aiwg index discover` capability-search subcommand as #1214; `skill-discovery` framing rule as #1215; port to other 9 providers as #1216.

  New helper `isKernelSkill()` in `tools/agents/providers/base.mjs`. Claude provider's `deploySkills()` partitions and routes via `kernelSkillsPath`. Research backing the design at `.aiwg/research/findings/skill-budget-landscape-2026-05.md` (provider survey), `.aiwg/research/findings/zero-server-index-tech-2026-05.md` (FTS5 / sqlite-vec / hnswlib trade-off table), `.aiwg/architecture/audit-index-subsystem-2026-05.md` (existing index subsystem audit, 450-LOC implementation path).

- **`PROF-*` node IDs in citation-sidecar parser** (#105). `src/artifacts/citation-parser.ts` accepts `PROF-[POFG]-[a-z0-9-]+` (`PROF-P-` people, `PROF-O-` orgs, `PROF-F-` funders, `PROF-G-` groups) alongside `REF-\d+` at all three call sites: `extractRefsFromTable`, `parseCitationSidecar` (frontmatter `ref` validation), and `buildRefToPathMap` (indexer node-id mapping). Centralized into module-level `NODE_ID_PATTERN` (anywhere-match `/g`) and `NODE_ID_FULL` (anchored validator) so the regex can't drift across sites; new `isNodeId(value)` typed predicate exported for downstream consumers. Purely additive — both ID spaces are unambiguous and prefixed, so no fixture or codepath collides. Unblocks research-corpus projects building entity-profile graphs (`profile→REF` edges natively traversable via `aiwg index neighbors`). 7 new unit + integration tests covering all four type codes, malformed-shape rejection, and a `buildIndex` round-trip with a `PROF-P-marks-samuel-edges.md` sidecar producing `cites` edges to `REF-803` / `REF-779`.
- **Claude Code plugin builds for the 6 missing frameworks** (#1152). New plugins: `forensics` (13 agents, 19 skills from `forensics-complete`), `security-engineering` (2 agents, 7 skills), `research` (8 agents, 20 skills from `research-complete`), `media-curator` (6 agents, 18 skills), `ops` (12 agents, 2 flat skills from `ops-complete`), `knowledge-base` (2 skills). Each plugin gets a `PLUGIN_CONFIGS` entry in `tools/plugin/package-plugins.mjs`, a generated `plugins/<name>/` directory with `.claude-plugin/plugin.json` (CalVer `2026.5.0`) and `README.md`, plus a `marketplace.json` entry. Marketplace coverage went from 7 plugins to 13. Plugin name `security-engineering` chosen over `security` to avoid collision with the `addons/security/` addon. Source-to-plugin payload verified 1:1 against `agentic/code/frameworks/<src>/{agents,skills}`.
- **Project-local lifecycle — Phase 1: Activity log** (#1037 Phase 1). New `src/extensions/project-local-activity.ts` emits inline lifecycle events at per-bundle, per-provider granularity that the generic post-command hook can't capture. Wraps the storage adapter; non-blocking writes (failures logged to stderr, never break the underlying op). Encodes 12 design events (`discover`, `deploy`, `deploy-failed`, `conflict`, `shadow-acknowledged`, `shadow-refused`, `remove`, `remove-mutated`, `remove-conflict`, `remove-force`, `promote`, `promote-failed`) using the frozen `ACTIVITY_OPERATIONS` enum (`deploy`/`delete`/`promote`/`query`) with the design event name as the summary prefix — no breaking change to the rule. `emitDiscoverEventsDeduped()` provides noise control for read-only operations: dedupe by `(name, type)` against the recent log tail. Wired into `deployProjectLocalBundles` for shadow resolutions and per-provider deploy success/failure events. 6 new unit tests.
- **Project-local lifecycle — Phase 2: project-local-aware `aiwg remove`** (#1037 Phase 2). New `src/extensions/project-local-remove.ts` implements cases 1–6 from the [#1048 design](.aiwg/architecture/design-aiwg-remove-revert.md): pristine (delete), mutated (refuse + prompt; `--force` overrides), missing (silent success), replaced (refuse — never destroy another bundle's deploy, even with `--force`), permission-denied (partial revert with registry preserved per-provider), source-deleted-before-remove (revert from registry hashes anyway). Source under `.aiwg/<type>/<name>/` is **never** deleted — load-bearing invariant. Detection uses a new `InstalledEntry.artifactHashes` field recorded at deploy time by `hashBundleArtifacts()`; older entries without hashes fall back to "unhashed" (same refuse-by-default behavior as case 2). Routing: `removeHandler` in `subcommands.ts` detects project-local entries in `installed` and routes to the new handler; non-matching ids fall through to the existing plugin-uninstaller path. CLI flags: `--force`, `--dry-run`, `--provider <p>`, `--keep-registry`. 15 new unit tests.
- **Project-local lifecycle — Phase 3: `aiwg doctor` project-local section** (#1037 Phase 3). New `src/extensions/project-local-doctor.ts` builds the section per the [#1049 design](.aiwg/architecture/design-doctor-log-promote.md). Reports: per-type counts with bundle-id listing, validation errors (top 10 inline + "+N more"), active shadows (informational ⚠ for non-safety, !! for acknowledged), denylist violations (✗), drift (hash deployed file vs registered `artifactHashes`), provider deployment matrix from installed entries. New flags: `aiwg doctor --project-local` (this section only), `--quiet` (suppress informational subsections). Section fully suppressed when no project-local content exists. Doctor exits 0 unless validation errors / denylist violations / drift are present — shadows alone do not fail doctor by design. 8 new unit tests.
- **Project-local lifecycle — Phase 4+5: `aiwg promote` graduation** (#1037 Phases 4+5). New `src/extensions/project-local-promote.ts` operationalizes the identical-form portability invariant ([ADR #1038](.aiwg/architecture/adr-identical-form-portability.md)). CLI: `aiwg promote <name> [--to upstream|corpus <path>] [--dry-run] [--cleanup] [--force]`. Pre-flight: bundle exists, destination doesn't already exist (refuses overwrite), no `@.aiwg/` references that would dangle (refuse without `--force`). Operation: SHA-256 snapshot of every source file → recursive copy → re-hash every destination file → roll back (delete dest) on any mismatch → registry source flips from `'project-local'` to `'bundled'` (or `'corpus'`) → emits `promote` (or `promote-failed`) to activity log. `--cleanup` removes the `.aiwg/<type>/<name>/` source after a successful copy. 10 new unit tests. New `promoteHandler` in `subcommands.ts`; new `promoteCommand` in `commands/definitions.ts`.
- **`aiwg new-bundle` scaffolding** (#1050). New `src/extensions/project-local-scaffold.ts` creates a complete `.aiwg/<type>/<name>/` bundle in one command: valid manifest (validates against `BundleManifestSchema` out of the box), starter artifact (`--starter skill|rule|agent|minimal`), and README that includes the identical-form portability reminder + `aiwg promote` walkthrough. Aliases: `new-extension`, `new-addon`, `new-framework`, `new-plugin` infer `--type` from invocation. Type-specific stubs: `src/.gitkeep` for framework, `payload/.gitkeep` for plugin. Refuses to overwrite existing bundles. 11 new unit tests.
- **Test matrix for project-local lifecycle** (#1046). New `.aiwg/testing/test-strategy-project-local.md` maps every #1046 matrix row to its owning test file with status. New `test/unit/extensions/project-local.test.ts` (9 cross-cutting tests: D-8 path-traversal at schema layer, D-9 unicode names, C-2 three-way collision, C-3 cross-type id collision). New `test/integration/project-local-deploy.test.ts` (6 tests against real `deploy-agents.mjs`: per-type provider paths claude+cursor, `--dry-run` no-write, multi-provider sequential, source preservation, idempotent re-run). New `test/uat/project-local-flow.uat.ts` (UAT round-trip + safety-critical shadow refusal). Wired into `config/vitest.uat.config.js`.
- **Design — `aiwg remove` revert semantics** (#1048). New `.aiwg/architecture/design-aiwg-remove-revert.md` specifies the per-case behavior table (cases 1–7) for `aiwg remove` against project-local artifacts when deployed files are not in pristine state. `--force` invariants are narrowly scoped: skip case-2 prompt only; never deletes source under `.aiwg/<type>/<name>/`; does not authorize destroying another bundle's deploy or bypassing OS permission errors. Specifies `artifactHashes` registry shape for hash-based detection. Per-case activity log entries enumerated.
- **Design — Doctor + activity-log + `aiwg promote`** (#1049). New `.aiwg/architecture/design-doctor-log-promote.md` covers three operational concerns: doctor section additions (per-type counts, validation, shadows informational vs blocking, drift detection, provider matrix), activity log schema (12 events with summary shape, non-blocking writes, discover dedupe), and `aiwg promote` CLI surface (hash-verified copy with rollback, `--dry-run`/`--cleanup`/`--force`, registry source-flip).
- **Customization docs — Path A/B/C structure** (#1051). `docs/customization/README.md` restructured: Path A (project-local, recommended for most users), Path B (fork, for upstream contributions), Path C (corpus, cross-project sharing). New `docs/customization/project-local-quickstart.md` (5-minute first bundle), `project-local-lifecycle.md` (full operator surface), `project-local-troubleshooting.md` (manifest validation, shadow warnings, drift detection, remove/promote failures, activity log issues), `from-fork-to-project-local.md` (per-category migration guide for operators currently maintaining a fork). New `examples/project-local/README.md`.
- **Disambiguation doc — extensions vs addons vs frameworks vs plugins** (#1052). New `docs/customization/extensions-vs-addons-vs-frameworks-vs-plugins.md`: one-sentence definitions, comparison table, decision tree, plugin-vs-content distinction, graduation paths, cross-references to ADRs and the manifest schema.
- **CLI reference updates** for new commands. `docs/cli-reference.md` gains full entries for `new-bundle` and `promote`; `remove` rewritten for project-local routing (`--force`/`--dry-run`/`--provider`/`--keep-registry` flags, source preservation invariant, activity log emissions); `doctor` updated with `--project-local` and `--quiet` flags + project-local section description.
- **Project-local artifact discovery — read-only scan + manifest validation** (#1034, epic #1033). New `src/extensions/manifest.ts` ships the unified `BundleManifestSchema` (Zod) per the #1044 design — discriminated nested config (`addonConfig`, `frameworkConfig`, `extensionConfig`, `pluginConfig`), strict validation rejects unknown top-level keys, DoS limits (64 KB manifest, 200 bundles, 50 keywords, 20 overrides), `safety-critical`/`overrides` fields per #1041, forward-compat `manifestVersion: '1'` discriminator. New `src/extensions/project-local-discovery.ts` scans `.aiwg/{extensions,addons,frameworks,plugins}/<name>/manifest.json`, validates each, returns structured bundles + per-manifest errors. Symlinked bundle dirs refused unless `--allow-symlinks` (#1042 T3); legacy `.aiwg/frameworks/registry.json` naturally ignored (only directories with `manifest.json` are bundles); case-insensitive id collisions within a type are refused (NFR-PL-6). Wired into `aiwg list`: project-local bundles surface in the standard output with `[project]` source label; new `aiwg list --project-local` filters to project-local-only with per-type counts and validation-error display. Read-only — no deployment side effects (deploy lands in #1035). 34 new unit tests (manifest schema + scanner). Tests pass; tsc clean; no regressions across 801 suite.
- **Skill quality system — `aiwg skill-lint` + sticky PR comment** (#1015 Phases C–D). New `aiwg skill-lint <path...> [--rubric strict|standard|lenient] [--json]` CLI scores SKILL.md files against a four-dimension rubric (Schema 40%, Description 20%, Discoverability 20%, Body 20%). Three thresholds: lenient ≥40, standard ≥60, strict ≥80. Companion CI workflow `.gitea/workflows/skill-lint-pr.yml` runs the linter on changed SKILL.md files in PRs and posts a single sticky comment with per-dimension scores via the Gitea API directly — no third-party action dependency. Rubric documented in `docs/skills/quality-rubric.md`.
- **SKILL.md frontmatter linter + CI gate** (#1014). New `tools/linters/skill-frontmatter-linter.mjs` validates SKILL.md YAML frontmatter (parse + required `name`/`namespace`/`description`/`platforms`). New `validate-skill-frontmatter` job in `.gitea/workflows/metadata-validation.yml` runs it against the entire `agentic/code/` corpus on every PR. Surfaced and gated 317 pre-existing violations cleaned up under #1015 Phase A.
- **`aiwg validate-metadata` now picks up SKILL.md** (#1015 Phase B). `MetadataValidator.findManifestFiles` extended to match `SKILL.md` alongside `manifest.md`/`BEHAVIOR.md`. Routing dispatches by filename: SKILL.md goes through a new `validateSkillManifest` method using `SkillFrontmatterSchema` (encapsulated per artifact type — no inline `if isFooFile` branching). Adding a new artifact type is now an additive change.
- **Schema additions to `SkillFrontmatterSchema`** (#1015 Phase B): `triggers`, `aliases`, `deprecated_names` are now declared (were silently passing through `passthrough()`).
- **ADR — SKILL.md frontmatter schema policy** (#1015 Phase B). `.aiwg/architecture/adr-skill-md-frontmatter-schema.md` codifies the policy: `name`/`namespace`/`description`/`platforms` required; `user-invocable: true` required for slash-invocable skills; `triggers`/`aliases`/`commandHint` recommended.
- **Project repo topology in `.aiwg/aiwg.config`** (#994). New `remotes` block declares `primary` (CI/issues/PRs), `issue_tracker`, `ci`, and `secondary[]` (mirrors with `push_on_release` flag). `resolveRemotes()` helper applies defaults — when absent, `origin` is treated as primary, fully back-compat. `aiwg doctor` validates that every named remote exists in `git remote`. Closes a class of "agent guessed wrong" failures for projects running on Gitea/GitLab/internal GitHub with a public mirror.
- **`resolveRemoteProvider(url)` helper** (#997). Returns `'github' | 'gitlab' | 'gitea' | 'unknown'` from a remote URL. Self-hosted instances without a tell-tale hostname return `'unknown'` so callers ask the operator instead of guessing.
- **Delivery / repo-control policy in `.aiwg/aiwg.config`** (#995). New `delivery` block declares `mode` (direct / feature-branch / pr-required), `default_branch`, `branch_naming.prefix_by_type`, `merge_style`, `delete_branch_on_merge`, `force_push_policy`, `require_ci_green`, `require_signed_commits`, `auto_close_issues`, `issue_comment_on_cycle`. `resolveDelivery()` applies conservative defaults that match what AIWG agents do today — no regression for existing projects. `aiwg doctor` enum-validates and best-effort checks `default_branch` exists in git.
- **Repo topology emitted into `AIWG.md` / `AGENTS.md`** (#998). `aiwg use` now interpolates a `## Repo Topology` section into the Claude hook file and every template-based provider (codex / cursor / factory / hermes / opencode). Agents see primary/secondary remote URLs at session start without reading `.aiwg/aiwg.config` directly. Empty when no `remotes` block configured.
- **`aiwg config show --project [--json]`** (#999). New CLI surface for inspecting the resolved project config: providers, installed frameworks, and the resolved remotes topology (with URLs resolved via `git remote get-url`). `--json` flag for CI scripts. Errors with `ERR_NO_PROJECT_CONFIG` and a helpful hint when `.aiwg/aiwg.config` is absent.
- **`aiwg config get|set --project <key> [<value>]`** (#1006). Read and write the project config from the CLI without hand-editing JSON. Dotted paths (`delivery.mode`, `remotes.primary`). Enum validation on `set` for `delivery.mode` / `delivery.merge_style` / `delivery.force_push_policy` rejects unknown values with a clear hint listing allowed members. Boolean coercion for the five `delivery.*` boolean fields. Read-modify-write preserves unrelated fields via `writeAiwgConfig()` (atomic, secret-safe).
- **Intake-wizard delivery-policy question** (#1005). `/intake-wizard` now asks "How does your team ship code?" with three preset answers (`direct` / `feature-branch` / `pr-required`) plus an advanced sub-flow for `merge_style`, `force_push_policy`, `require_signed_commits`. `default_branch` derived from `git symbolic-ref HEAD` — handles `master → main` migrations gracefully.
- **`@$AIWG_ROOT/` token system** — install-path token for all AIWG corpus refs; resolves to repo root (dev), `$(npm root -g)/aiwg` (npm), or `$AIWG_ROOT` env var (custom); any env var usable as `@$TOKEN/path`; `.env` support; 1,099 bare refs migrated across corpus
- **`.aiwg/` reference contract** — normalized path allowlist derived from `memory.creates` in manifests; Tier 1 (always present) and Tier 2 (framework-specific) documented; `validate-component` and `dev-doctor` enforce dynamically; `memory` field added to all manifests (#632, #633)
- **aiwg-dev addon** — full developer toolkit: `validate-component` (PASS/WARN/FAIL link classification), `dev-doctor` (Section 4 subchecks for `.aiwg/`, bare refs, `.claude/` refs), `link-check` skill (per-file/corpus/`--fix`/`--report`/`--fail-on-warn`), `devkit-*` scaffolding skills (#634–#636)
- **No-escape rule** — all `@<path>` patterns processed regardless of backtick/code-block context; documented in `aiwg-dir-reference-contract.md` and `corpus-navigation-guide.md` (#635)
- **Corpus navigation guide** (`docs/development/corpus-navigation-guide.md`) — mental model, thin skill principle, composite skill pattern, reference tiers, ordering/grouping, anti-patterns
- **318 `.claude/` refs migrated** — all `.claude/commands/`, `.claude/rules/`, `.claude/agents/` refs in `agentic/code/` replaced with `@$AIWG_ROOT/` corpus paths; skills now compose correctly via links (#638)
- **`aiwg sync`** — update + redeploy + health check; `--dry-run`, `--quiet`, `--skip-update`, `--provider`, `--channel`, `--frameworks` flags (#482)
- **Mission Control (`aiwg mc`)** — 9 subcommands: `start`, `dispatch`, `status`, `watch`, `abort`, `pause`, `resume`, `stop`, `list`; JSONL event log; persistent sessions; `--drain` on stop (#483)
- **AIWG Steward agent** — installation custodian; DETECT→BASELINE→CHECK→PLAN→CONFIRM→EXECUTE→VERIFY→REPORT logic (#481)
- **MC Conductor agent** — live orchestrator inside Mission Control sessions (#483)
- **Provider-watcher** (`tools/daemon/`) — scheduled provider update detection, task execution, automatic PR creation (#615)
- **Cross-session daemon memory** (`#608`) — episodic + semantic + working memory tiers persisting across daemon restarts; `MemoryManager` with TTL-based eviction and cross-session retrieval
- **Daemon — fully operational** — web UI (localhost:7474), YAML profiles, scheduled task runner, multi-room Telegram, autonomous engine with safety constraints, Docker containerization (#520–#534)
- **Behaviors** — BEHAVIOR.md format spec, `hooks:`/`triggers:`/`inputs:`/`scripts/`; framework source dirs; `aiwg add-behavior` scaffolding; OpenClaw deployment (#540–#543)
- **OpenClaw** — 10th platform; agents/commands/skills/rules/behaviors to `~/.openclaw/`; ClawHub publication documented (#535)
- **SOUL.md system** — `soul-create`, `soul-validate`, `soul-enable`, `soul-disable`, `soul-status`, `soul-enhance`, `soul-apply`, `soul-blend`; four pre-built SDLC souls (#437, #438)
- **AIWG.md hook file** — decoupled context injection; `hook-enable`/`hook-disable`/`hook-regenerate`/`migrate-hook`; multi-provider equivalents (#439–#446)
- **Remote install system** — install frameworks, addons, extensions from registry without cloning (#557)
- **Project-level `aiwg.config`** — provider registry, deployment manifest, `aiwg run` scripts; XDG-compliant resolution (#621)
- **aiwg-guide skill** (`agentic/code/addons/aiwg-utils/skills/aiwg-guide/`) — contextual help skill; auto-activates on AIWG usage questions; covers all 50 commands and 9 providers (#616)
- **Concierge agent** (`tools/daemon/`) — persistent front-facing agent for daemon interactions; intent router and response translator
- **Skills as canonical extension type** — `SourceExtensionType`/`DeploymentExtensionType` aliases; `CommandHint` interface; `SkillMetadata` expanded; skill-command translator; 56 command definitions converted; provider classification; `aiwg add-command` deprecation (#546–#552, #555, #538)
- **Hermes as full platform** — `--provider hermes`; 96 skills declare compatibility; token-optimized AGENTS.md; 5-tool MCP whitelist; `hermes-quickstart.md`
- **Copilot provider overhaul** — `.agent.md`, `.prompt.md`, `.instructions.md` with `applyTo` globs; `aiwg mcp install copilot` generates `.vscode/mcp.json` (#577–#580)
- **Windsurf provider update** — `.windsurf/rules/` with `trigger: always_on`; dual skill deploy (#574–#576)
- **ops-complete framework** — Kubernetes-inspired envelope; 6 JSON Schema kinds; 4 rules, 2 agents, 3 templates, 2 skills; `sys`/`it`/`dev`/`stream` extensions (#491)
- **Composable RULES-INDEX hierarchy** — component-owned indexes assembled at deploy time (#496–#500)
- **RLM enhancements** — `quality_gate`, `preferred_model`, `chunking_strategy`, `batch_size`; `rlm-self-refine`, `rlm-divide-conquer`, `rlm-filter-recurse` examples; 6 antipatterns documented (#618–#620)
- **Prose-integration addon** — OpenProse program integration; `prose-setup`, `prose-reader`, `prose-run`, `prose-validate`, `forme-manifest`; `prose-bridge` rule (#619, #620)
- **Getting-started guide series** — 15 scenario-based articles in `docs/getting-started/`
- **CLI shared display module** (`src/cli/ui.ts`) — chalk/ora/cli-table3; brand mark `◆`; TTY/CI-aware degradation; quiet/JSON mode
- **User-level config subsystem** — `aiwg config get|set|list|validate|reset|path`; XDG resolution (#545)
- **Skills CLI subsystem** — `aiwg skills list|search|install|info`; local/clawhub/openclaw adapters (#539)
- **Domain grounding agents** — security, performance, compliance, technology grounding agents; 40% domain accuracy improvement (#184)
- **Agent constraint learning** — persistent domain rules learned from reviewer corrections (#146)
- **Agent-loop rename** — `ralph-loop` → `agent-loop`; loop taxonomy; `al:` shortcut (#558)
- **YAML metalanguage schemas** — flow, agent, rule, skill JSON Schema definitions (#447)
- **Verbalized sampling addon** — diversity-tuning skill, content-diversifier agent, 3 strategies (#20)
- **README overhaul** — 90+ research citations, six-component deep dive, platform entries (#501)
- **Provider alignment audits** — full audits for all 11 platforms (#560–#569)
- **Self-maintenance rule** (`agentic/code/frameworks/sdlc-complete/rules/self-maintenance.md`) — CLI-first maintenance principle; pre-flight trigger table for long orchestration sessions; NL pattern translations; proactive AIWG.md guidance (#484)
- **Hermes MCP sidecar architecture** — MCP sidecar (#449); minimal 5-tool whitelist (~3,000 token schema vs 12,000+ full surface) (#451); `delegate_task` pattern (~200 tokens vs 3,000–8,000 direct) (#452); Hermes platform frontmatter on skills (#453); token-optimized AGENTS.md template (#450)
- **Token metrics modules** — token-per-artifact-line tracking (#173), token budget management with 70/30 split (#144), pattern-based quality scoring with JSON patterns per artifact type (#192), feedback A/B testing infrastructure (#148); unit tests for all four modules
- **Model evaluation suite** (`tools/eval/`) — configurable eval framework for local and cloud models; 6 dimensions, 9 initial test cases; Markdown and JSON reports; backed by `@matric/eval-client` from Gitea npm registry; standard benchmark scores included when `matric-eval` binary is present (#433, #488)
- **`native-ux-tools` rule** — agents must prefer platform-native interaction tools; platform capability matrix for all 8 providers; fallback to formatted markdown (#448)
- **Local/Ollama provider** — first-class provider with local model support documentation and catalog entries (#434)
- **Hybrid artifact addressing** (#187) — hybrid system combining file path and semantic URN addressing; `@path`, `@?"query"`, `@#tags`, `@phase:type`; sub-100ms in-memory index
- **`aiwg index` enhancements** — flexible graph types, deploy next-steps guidance, verbose mode (#426)
- **Community model testing guide** — contribution guide for community model testing (#435)
- **Diagram generation rule elevated** — `diagram-generation` promoted to standard utility rule (#430)
- **Complete docset enforcement** (#429) — rule enforcing full documentation artifact generation per release
- **Claude Code `@`-link best practices** (#427) — guidance for `@`-link usage in agent memory contexts
- **MCP sidecar integration docs for all 8 providers** (#503–#510) — full integration guides at `docs/integrations/{provider}-mcp-sidecar.md`; minimal + full config templates for cursor, opencode, warp, windsurf; sidecar section appended to all 8 provider quickstart guides
- **`aiwg mcp install windsurf` and `aiwg mcp install warp`** — two install targets added; generate `~/.codeium/windsurf/mcp_config.json` and `~/.warp/mcp.json`
- **`aiwg ralph --attach`** — stay attached to an agent loop's output after launch; streams live to stdout; Ctrl+C detaches without stopping the loop
- **`aiwg ralph-attach [--loop-id <id>]`** — re-attach to any running agent loop's output stream from any terminal session
- **`.gitignore` advisory** (#553) — `aiwg use` and `aiwg new` advise `.gitignore` patterns for AIWG runtime directories (`.aiwg/working/`, `.aiwg/ralph/`, `.claude/`, etc.)
- **MCP config injection** (#554) — `aiwg config` can inject MCP server configurations into supported providers
- **Claude Code reference expansion** (#570–#573) — Agent Teams, scheduled agents, remote triggers, and worktree isolation documented in depth; `subagent_type` catalog audited against Claude Code built-in types
- **Test fixtures refactor** (#614) — hardcoded model names extracted into shared fixtures across test suites
- **VS Code extension** — `vscode-extension/` directory; `@aiwg` Copilot chat participant with `/deploy`, `/status`, `/skill`, `/pipeline`, `/eval`, `/productionize` routing; MCP auto-config (idempotent `.vscode/mcp.json` writer); status bar showing installed frameworks + providers; sidebar tree views (Status, Frameworks, Scripts); bundled JSON Schema for `aiwg.config.json` (autocomplete + inline validation); brand assets (favicon, logo, 128×128 marketplace icon, activity bar icon) (#623)
- **Daemon platform tier classification** — Tier 1 (native headless: claude-code, opencode, warp, openclaw, codex), Tier 2 (PTY adapter secondary: claude-code + codex), Tier 3 (unsupported — IDE/display server required: copilot, factory, cursor, windsurf); `daemon_tier` and `daemon_pty_adapter` fields in capability matrix; `getDaemonTier()` and `daemonCapableProviders()` TypeScript helpers (#656)
- **PTY adapter** (`tools/daemon/pty-adapter.mjs`) — bridge any Tier 1 platform TUI over a pseudo-terminal using `node-pty`; `aiwg daemon pty start <platform>`, `pty list`, `pty stop <session-id>`; session state persisted to `.aiwg/daemon/pty/<sessionId>.json`; `node-pty` added as `optionalDependency` with graceful fallback error (#656)
- **Contract syntax for skills** — `requires:`, `ensures:`, `errors:`, `invariants:` contract fields on SKILL.md files; `contract-manifest` skill generates human-readable chain manifests with data-flow wiring analysis and optional Mermaid diagram; `contract-validate` skill gives pass/fail verdict on skill chains at wiring time, catching missing dependencies before runtime; `--strict` and `--external` flags (#644)
- **`issue-planner` skill** (sdlc-complete) — research-grounded SDLC issue planning; dispatches parallel research agents (best practices, current research, vendor docs), generates full SDLC doc corpus with gate checks, produces prioritized dependency-ordered issue backlog, requires human approval before filing, outputs `address-issues` invocation instructions
- **`induct-research` skill** (research-complete) — research analogue of `address-issues`; accepts any target (file, directory, URI, issue reference), classifies and analyzes sources in parallel, routes filing to Gitea MCP / GitHub CLI / Jira REST / Codehound; `--induct-research` flag on `issue-planner` collects references found during parallel research and files structured induction tasks; supports `AIWG_RESEARCH_REPO` env var
- **`human-authorization` rule** (HIGH, aiwg-utils) — agents must seek explicit human authorization before irreversible or high-stakes actions implied by findings; Rule 1: recommendation ≠ authorization; five enforceable rules with agent authoring guidance (#655)
- **OpenProse antipattern rules** (aiwg-utils) — 5 rules derived from OpenProse research (#617): `god-session` (HIGH: >7 responsibilities → decompose), `vague-discretion` (HIGH: gate conditions must be concrete and measurable), `context-bloat` (MEDIUM: pass file paths not contents), `parallel-then-synthesize` (MEDIUM: parallelism is wrong when tasks aren't independent), `implicit-dependencies` (MEDIUM: sub-agents start clean; pass all context explicitly); aiwg-utils grows from 7 to 13 rules (#648)
- **`prose-detect` skill** (prose-integration) — centralized OpenProse installation detector; 7-signal priority chain: env var → AIWG config → AIWG-local install → project plugin manifest → user home → global CLI → not found; `autoDetect: true` in manifest (#649, #650)
- **`prose-install` skill** (prose-integration) — install OpenProse with user confirmation; `npx` → `git clone` fallback
- **`prose-resolution` rule** (prose-integration) — canonical path resolution protocol; all prose skills delegate detection to `prose-detect` rather than hardcoding paths
- **prose-integration addon completion** — `prose-detect` + `prose-install` + `prose-resolution` + `docs/integration-guide.md`; Step 0 detection centralized across all prose skills (`prose-run`, `prose-validate`, `forme-manifest`, `prose-reader`); contract fields on all skills; 7-skill count (#649)
- **`[all]` platforms token** — `platforms: [all]` in agent `.md` files replaced with the target platform at deploy time; `injectPlatform` option in base deployer; 5 grounding/diversifier agents converted from hardcoded lists to `[all]` (#651, #652, #653)
- **OpenProse research review report** (`docs/reports/openprose-review.md`) — basis for 5 new antipattern rules (#617)
- **agentic-installer addon** — `setup.aiwg.io/v1` SetupManifest YAML language for cross-platform, script-first installation workflows; JSON Schema covering all 7 step types (`script`, `detect`, `ask`, `verify`, `agentic`, `platform-route`, `chain`), platform matrix, params, prerequisites, recovery procedures, and briefing; `installer-agent` specialized persona; 3 skills: `setup-generate` (discover project, assemble manifest + scripts), `setup-run` (execute manifest with platform detection, param collection, 6-phase flow, dry-run, recovery confirmation), `setup-validate` (schema + reference + consistency + agentic-step audit); 11 cross-platform script templates (clone, install-deps for ubuntu/fedora/macos/windows, configure, verify, reset, hub-chain); lib helpers (`detect.sh`, `params.sh`, `verify.sh`, `detect.ps1`); rules: `installer-safety` (7 mandatory behaviors) + `installer-authoring` (5 rules); script-first design — `type: agentic` is exception handling only (#663–#667)
- **`aiwg-ci-safety` rule** (HIGH, aiwg-dev) — agents may never modify `.gitea/workflows/` without explicit human authorization; CI templates for user projects live in `agentic/code/frameworks/*/ci/` (inert source data, not AIWG's own CI); Gitea is the authoritative CI forge; GitHub is publish-only mirror; no agentic self-modification of CI pipelines; includes per-action allowed/forbidden table; `skill-placement.md` and `addon-boundaries.md` updated with CI template disambiguation sections
- **Skill namespace strategy** — ADR-driven three-layer system: `aiwg-{name}` slug prefix (universal collision prevention), `aiwg/` subdirectory (structural isolation), `namespace: aiwg` frontmatter (MCP alignment); collision detection wired into `use`, `doctor`, and `validate-metadata`; per-platform deployment adapters for all 10 platforms (#695–#704)
- **`aiwg serve`** — local HTTP server for AIWG web dashboard; WebSocket PTY stream bridge delivers live terminal output to the browser (#serve)
- **Mission Control Web UI** — React app with xterm.js terminal viewer, telemetry dashboard, fortemi-react panel (#web)
- **Artifact index: typed edges & filename-metadata** — cross-graph set queries (`union`, `intersection`, `difference`); citation sidecar parser; typed edge extraction; filename-metadata node strategy derives metadata from filename regex without reading file content; `MetadataSupplementConfig` enriches nodes from sidecar files (#723)
- **`no-time-estimates` rule** (HIGH, aiwg-utils) — agents must express effort in agent-oriented units: scope count (atomic deliverables), agent count and roles, parallelism map (parallel vs sequential batches), pass estimate (iterations to quality gate); wall-clock estimates (`N days/hours/weeks`, "expected duration", "this should be quick") are prohibited (#708)
- **Graph backends guide** (`docs/development/graph-backends.md`) — documentation for pluggable graph storage backends
- **Specification-complete layer (Layer 3 + Layer 4)** — 6 new behavioral specification templates (`state-machine-spec` DES-SM, `decision-table` DES-DT, `activity-diagram-spec` DES-ACT, `method-interface-contract` DES-MIC, `data-flow-spec` DES-DFS, `pseudocode-spec` DES-PSC) in `analysis-design/`; `flow-use-case-realization` orchestration command for multi-agent behavioral spec generation with 4-reviewer parallel review; ABM gate deepened with sections 3a (behavioral specs ≥80% coverage) and 8a (pseudo-code specs for first iteration); `check-traceability` rewritten for 6-layer enforcement (UC ↔ BS ↔ IC ↔ PC ↔ code ↔ tests) with orphan detection, `--fix` mode, and coverage metrics; `sdlc-accelerate` Phase 3 updated; 8 new `.aiwg/` artifact directories in framework manifest (#740–#746)
- **`agentic/code/addons/semantic-memory/`** — kernel addon: `memory-ingest`, `memory-lint`, `memory-query-capture`, `memory-log-append`, `memory-log-render` skills; `memory-log-event` JSON Lines schema with 10 op types (5 kernel + 5 training-specific); `core: true, autoInstall: true` (#823, #826, #827, #828, #829)
- **`agentic/code/addons/llm-wiki/`** — wiki addon with 5 profile templates (book-companion, personal, research-deep-dive, business-team, generic), schemas/page-schema, Obsidian integration docs, and `crossRefStyle: wikilink` topology; depends on semantic-memory kernel (#831)
- **`MemoryTopology` + `CrossRefStyle` TypeScript types** — in `src/extensions/types.ts`; extends `MemoryFootprint` with optional `topology` field; declared in all 4 consumer framework manifests (sdlc-complete, research-complete, forensics-complete, media-curator) (#825)
- **Profile picker for addons with multiple templates** — `aiwg use <addon>` detects `templates[]` array in plugin manifest, prompts user interactively (TTY) or reads `--profile <name>` flag, writes chosen selection to `.aiwg/<namespace>/config.json`
- **`validateMemoryTopology()` method** — in `MetadataValidator` at `src/plugin/metadata-validator.ts`; validates 6 required topology fields, `crossRefStyle` enum membership, `.aiwg/` namespace convention, non-empty `derivedPages`, array types for `lintRules`/`ingestRequires`
- **Kernel delegation sections** — `induct-research`, `intake-from-codebase`, `workspace-health`, `corpus-health`, `cleanup-audit` SKILL.md files gain a "Kernel Delegation" section documenting how they call `memory-ingest`/`memory-lint` under the hood while preserving their public UX (#830)
- **ADR-021** — Semantic Memory Kernel Architecture at `.aiwg/architecture/decisions/ADR-021-semantic-memory-kernel.md`; locks 6 decisions (location, interface, schema location, consumer ID resolution, backward compatibility, log format) (#824)
- **ADR-022** — AI Training Framework at `.aiwg/architecture/decisions/ADR-022-training-framework.md`; locks 10 decisions for the training-data pipeline; framework subsequently extracted to standalone repo (#822)
- **`training` marketplace plugin entry** — in `.claude-plugin/marketplace.json`, external source pointing at `jmagly/aiwg-training`; installable via `/plugin install training@aiwg` or `aiwg use training`
- **`docs/extensions/extension-types.md` MemoryTopology section** — documents the new contract with field table, `CrossRefStyle` enum table, and research-complete example
- **`aiwg session`** — self-healing session launcher; 5-step pre-flight: version check → `aiwg doctor` → deployment check → optional MCP inject → provider launch; `mcp` subcommand injects configured servers first; `--provider <p>` overrides provider; `--no-repair` skips auto-repair; repair escalates sync → npm reinstall → `aiwg feedback` escape hatch; IDE providers (cursor, windsurf, copilot, etc.) receive identical pre-flight then print start instructions instead of spawning a binary (#885)
- **`aiwg feedback`** — GitHub issue submitter; collects system context automatically (aiwg version, Node.js, OS, arch, provider, installed frameworks, shell); `--type bug|feature|doc|other`, `--title`, `--body`, `--no-context` flags; submission via `gh issue create --repo jmagly/aiwg` → browser URL pre-fill → stdout fallback; `report` alias; interactive prompts when TTY; surfaces from `aiwg doctor` on unresolvable issues (#885)
- **Session and feedback skills** — `agentic/code/addons/aiwg-utils/skills/session/SKILL.md` and `agentic/code/addons/aiwg-utils/skills/feedback/SKILL.md`; trigger patterns, examples, and clarification prompts for natural-language invocation across all providers (#885)
- **ADR template: Source Verification & Claim Tracking section** — table of Claim / Source / Verified / Date; unverified claims checklist blocks L2 acceptance (#863)
- **ADR template: Implementation Sketch section** — annotated code block, key integration points, known sharp edges (Phase 3) (#854)
- **ADR template: Concurrency and Shared State Model section** — concurrency model declaration, shared mutable state inventory, race conditions and mitigations, explicit out-of-scope (Phase 3) (#856)
- **ADR template: Testing Strategy section** — 5 layers: unit, integration, contract, performance, regression guard (Phase 3) (#858)
- **ADR template: Definition of Done section** — 5-level table L1 Proposed → L5 Verified; blocking-items checklist (Phase 3) (#860)

### Removed

- **Legacy `.aiwg/frameworks/registry.json` migration plumbing** (supersedes #1047 + #1054). The migration helpers (`migrateLegacyRegistry`, `checkLegacyRegistry`, `cleanupLegacyRegistry`, `hasElapsedMinorVersions`) and the `aiwg doctor` legacy-registry check were added on the assumption of external users with pre-#1040 installs. No such users exist — the only file in the wild was this repo's own dogfooding artifact. Removed: ~150 lines from `src/config/aiwg-config.ts`, the call from `aiwg init`, the wire-up from `aiwg refresh` (added in #1054 then immediately ripped out), the doctor check, the test block in `aiwg-config.test.ts`. Future fresh installs start on the unified `aiwg.config.installed` registry directly.
- **`agentic/code/frameworks/training-complete/`** (91 files, ~18K lines) — extracted to standalone repo at [`jmagly/aiwg-training`](https://github.com/jmagly/aiwg-training). History preserved via `git subtree split` (8 commits). Users on the training workflow install via `/plugin install training@aiwg`. Existing `.aiwg/training/` artifacts remain forward-compatible via the `memory.topology` contract.

### Changed

- **BEHAVIOR.md canonical shape — `metadata.scope` / `metadata.triggers`** (#1025). Three layers (files, daemon loader, validator) had diverged into three different shapes for the same data. Standardized on nested `metadata.*`. Daemon `behavior-loader.mjs` now reads `meta.metadata?.scope` and `meta.metadata?.triggers` (plural); replaced its homegrown YAML parser with `js-yaml` so it can actually represent nested mappings. Validator tightened to require `metadata.triggers` (dropped singular-trigger acceptance). All 7 BEHAVIOR.md files (6 from #1025, 1 lowercase `concierge.behavior.md` caught by #1018's CI run) updated to canonical shape.
- **`aiwg sync` renamed to `aiwg refresh`** (#932). The new name better matches the operation's semantics (re-deploy + health check, not a directional sync). `aiwg sync` continues to work as a deprecated alias and emits a runtime warning. Canonical docs (`CLAUDE.md`, `AIWG.md`, `docs/cli-reference.md`, agent playbooks, self-maintenance rule and templates) now use `aiwg refresh`. Removal target: after the 2026.5.x stable line; the alias will be removed in 2026.6.0.
- **Skill consumers respect resolved remotes** (#997). `commit-and-push`, `issue-create`, `issue-list`, `pr-review` SKILL.md prose updated to consult `resolveRemotes()` / `resolveRemoteProvider()` with explicit precedence: `--provider` flag > resolved `remotes.issue_tracker` URL host > legacy `.aiwg/config.yaml` ticketing > `CLAUDE.md` block > `local`. Self-hosted instances classified as `'unknown'` prompt the operator rather than guessing.
- **Skill consumers respect resolved delivery policy** (#1007). Same skills updated to consult `resolveDelivery()` for `mode` (controls branch creation + PR opening), `force_push_policy`, `require_signed_commits`, `branch_naming`, `merge_style`, `delete_branch_on_merge`, `require_ci_green`, `auto_close_issues`, `issue_comment_on_cycle`. Defaults preserve today's behavior.
- **`aiwg index build --help`** — now shows full usage including `--scope`, `--all`, user-defined graph usage, and `defaultBuild` semantics; `--graph` description updated to mention user-defined names (#660)
- **`docs/cli-reference.md` index section** — documents user-defined graphs (`index.graphs` config schema), `defaultBuild` behavior, doc-only repo example, and `--all` flag (#660)
- **`aiwg add-command`** — deprecated; `aiwg add-skill` is the replacement
- **All CLI commands** — consistent output via shared `ui.ts` module
- **`aiwg use` post-deploy guidance** — `<provider>/<framework>` keys; platform-appropriate next steps
- **Command count** — 50 → 55 (`behavior`, `daemon-init`, `ralph-attach`, `session`, `feedback` added)
- **`aiwg doctor` recovery output** — now surfaces `aiwg session --no-repair`, `aiwg sync`, and `aiwg feedback --type bug` as concrete recovery options when health checks fail
- **`aiwg serve` install hint** — updated to include `ws` (`npm install hono @hono/node-server ws`)
- **`tools/eval` — matric-eval dependency** (#488) — `EvalRunner` renamed to `AiwgEvalRunner` (composes `MatricEvalClient`); `EvalRunner` kept as backward-compat alias; `tools/eval/.npmrc` scopes `@matric` packages to Gitea registry
- **`aiwg use` output** — modern clean progress UI replacing legacy verbose output (#428)
- **`aiwg index stats`** — `--graph` flag now optional; flexible graph type support (#425, #426)
- **`aiwg index`** — deploy next-steps guidance added to post-build output; verbose mode flag
- **`CommandCategory` type** — extended with `'orchestration'` (Mission Control), `'config'`, `'ops'`, and `'daemon'` variants; CLI handler index updated with `skillsHandler`, `configHandler`, `opsHandler`
- **BEHAVIOR.md platform lists** — all 6 behaviors updated to the full Tier 1 daemon set `[claude-code, opencode, warp, openclaw, codex]`; `cursor` removed from concierge (Tier 3 — VS Code extension host required) (#654, #656)
- **aiwg-utils rule count** — 7 → 13 rules (added `human-authorization` + 5 OpenProse antipatterns)
- **aiwg-utils rule count** — 13 → 14 rules (added `no-time-estimates`)
- **CI enforcement** — "CI Green Before Done" added as HIGH enforcement rule in `CLAUDE.md`
- **`test:ci` simplified** — single `vitest run` covering unit + integration + characterization + smoke; UAT config kept separate
- **Framework count** — 6 → 5 locally (training-complete extracted to marketplace). Still 6 total if the marketplace plugin is counted.
- **Addon count** — 21 → 23 (+ `semantic-memory`, + `llm-wiki`)
- **`memory.topology` added to 4 framework manifests** — sdlc-complete, research-complete, forensics-complete, media-curator each declare their topology contract (#825)
- **`memory-log-event` schema extended** — 5 new training-specific op types (`format-convert`, `decontamination-check`, `preference-generate`, `synthetic-generate`, `dataset-version`); no breaking changes to existing kernel ops (#834)
- **Default consumer addon behavior** — when Fortemi is absent, `aiwg index` serves as the graph fallback (ADR-021 D3)
- **`.claude-plugin/marketplace.json` version** — bumped from stale `2024.12.4` to `2026.4.0` across marketplace metadata and all plugin entries

### Fixed

- **Cross-framework agent/command/skill filename collisions no longer overwrite silently** (#1169). When two AIWG frameworks ship a file with the same filename but different content (e.g., `forensics-complete` and `research-complete` both ship `agents/acquisition-agent.md`), the second deploy used to clobber the first with no signal. `tools/agents/providers/base.mjs deployFiles()` now records the framework slug per managed file in the `.aiwg-manifest.json` sidecar and detects two collision modes: **within-batch** (two source files in one deploy call) and **cross-batch** (a new deploy hits an existing sidecar entry from a different framework). Default is skip-with-loud-warning; `--force` is the explicit override (last-wins, sidecar updates owner). Identical-content cases still skip silently as `duplicate-identical`. New `extractFrameworkSlug()` helper exported. ADR at `.aiwg/architecture/adr-cross-framework-collision-guard.md` covers the design and defers source rename of the four documented collisions to [#1211](https://git.integrolabs.net/roctinam/aiwg/issues/1211) for 2026.5.1. 10 new unit tests in `test/unit/agents/cross-framework-collision.test.mjs`.
- **Claude Code `settings.json` hooks field shape** (#107). `aiwg use --provider claude` (and the CLI extension hook auto-registration introduced in #480) wrote the `hooks` field as an array of `{matcher, hooks}` objects. Claude Code requires an object keyed by event name with matcher-group arrays as values — the array shape was silently ignored and surfaced as `"hooks" must be an object mapping event names to matcher arrays; received array. This field was ignored.` from `/doctor`. Fixed in both writers (`src/extensions/claude-hooks-installer.ts` and `src/cli/cli-extension-loader.ts`). Already-broken settings heal in place: a legacy array-shaped `hooks` field is migrated to the object form on read; operator-authored entries are preserved; the AIWG-marker detector recognizes both shapes so backups are not double-created during migration. Run `aiwg refresh` (or any `aiwg use --provider claude`) once after upgrading to convert existing installs. 19 new/updated unit tests across the two installer modules.
- **Managed-marker no longer breaks Claude Code agent discovery** (#1059). `addManagedMarker()` in `tools/agents/providers/base.mjs` prepended `<!-- aiwg:managed v... ... -->` as line 1 of every deployed `.md` file, which shifted YAML frontmatter to line 2 and made all 189 deployed agents invisible to Claude Code's Task tool (`subagent_type` resolver). The marker now lives **inside** the frontmatter as a YAML comment (`# aiwg:managed v... ...`), keeping `---` on line 1 where the parser expects it. Files without frontmatter retain the legacy HTML-comment-at-top form (no parser to break). `MANAGED_MARKER_RE` matches both forms so legacy-marker files are still recognized as already-managed and don't get a second marker. Same fix benefits Codex / Copilot / Cursor / Factory / OpenCode / Warp / Windsurf / OpenClaw — every provider that loads agents from frontmatter. After upgrading, run `aiwg refresh` to redeploy.
- **`aiwg doctor` no longer false-positives on framework workspace dirs** (#1058). `src/extensions/project-local-discovery.ts` treated every directory under `.aiwg/{extensions,addons,frameworks,plugins}/` as a candidate bundle and emitted a "manifest.json absent" error for any directory without one. That tripped on the 7 framework workspace dirs (`archive/`/`projects/`/`repo/`/`working/`) created by `initializeFrameworkWorkspace()` under the same path namespace, producing `Validation: ✗ 7 errors` on every clean project. The scanner now silently skips directories without `manifest.json` — same "absent = not a bundle" semantics already applied to non-directory entries. `loadAndValidateManifest()` keeps its strict semantics for direct callers.
- **Factory provider now transforms SKILL.md frontmatter on deploy** (#1056). `tools/agents/providers/factory.mjs` previously copied `SKILL.md` verbatim, so deployed `.factory/skills/*/SKILL.md` retained Claude-native tool names (`Bash`, `Write`, `MultiEdit`) and bare model shorthand (`opus`/`sonnet`/`haiku`) inside `commandHint`. New `transformSkillFrontmatter()` rewrites indented `commandHint.allowedTools` and `commandHint.model`; new `mapAllowedToolsString()` tokenizer respects allowlist parens (`Bash(git *, gh *)` → `Execute(git *, gh *)`). `deploySkillDir()` in `base.mjs` now accepts an optional `transformSkillMd` callback so other providers can adopt the same pattern. 3 new regression tests in `test/integration/factory-deployment.test.ts`.
- **`aiwg doctor` is now provider-aware** (#1057). Doctor previously hardcoded `.claude/agents` and `.claude/commands`, so projects deployed to Factory/Codex/Cursor/Copilot/etc. saw "No agents deployed" even when their provider directories were fully populated. New `--provider <name>` and `--all-providers` flags; auto-detection scans `.factory/droids`, `.codex/agents`, `.cursor/agents`, `.github/agents`, `.opencode/agent`, `.warp/agents`, `.windsurf/agents`, plus root `AGENTS.md`. Per-provider checks resolve paths from each provider module's exported `paths.{agents,commands}` instead of literal `.claude/*` strings; output now reads "Factory Agents", "Codex Agents", etc. 3 new regression tests in `test/unit/cli/doctor.test.ts`; CLI reference updated.
- **`Test` and `Build` jobs in `ci.yml` no longer fail on sharp native build** (#1018). Both jobs used `npm ci --omit=optional` with a comment claiming the flag skipped sharp. It didn't. Sharp is a hard dep of `@xenova/transformers` (devDep); the flag actually skipped sharp's _own_ `optionalDependency` on the prebuilt `@img/sharp-libvips-linux-x64` binary, forcing a from-source gyp build that needed `libvips-dev` headers. Plain `npm ci` resolves sharp's prebuilt cleanly. Other workflows already used plain `npm ci`; only `ci.yml` carried the inherited workaround.
- **Five broken SKILL.md frontmatter files** (#1013). `argumentHint` values in 4 ralph skills (`ralph`, `ralph-status`, `ralph-abort`, `ralph-resume`) contained unquoted brackets and trailing tokens that failed strict YAML parse. Quoted as single-quoted scalars. `eval-report/SKILL.md` was missing the required `name:` field — added.
- **All 59 invalid YAML frontmatter files across SKILL.md corpus** (#1015 Phase A.1). Same bug class as #1013, found by a corpus-wide audit using the new linter. Fixed in three per-component PRs across uat-mcp, prose-integration, rlm, media-curator (9 files), media-marketing-kit (19 files), and sdlc-complete (31 files).
- **All 308 SKILL.md files missing `name:` field** (#1015 Phase A.2). Mechanical backfill from parent directory name across aiwg-utils, aiwg-dev, aiwg-evals, forensics-complete, guided-implementation, nlp-prod, research-complete, voice-framework, and the components from A.1. Source corpus (`agentic/code/`) is now 410/410 clean against the linter.
- **`aiwg validate-metadata`'s recursive walker now sees SKILL.md** (#1014). Previously hardcoded to match only `manifest.md`/`BEHAVIOR.md`, so SKILL.md was invisible to directory-mode validation even though the validator demanded `metadata.*` fields the files didn't have.
- **`aiwg ops init` no longer creates nested ops workspaces** (#935). `initWorkspace()` walks up from the target home looking for `OpsInventory.yaml` and refuses with a clear error and a suggested sibling path if it finds one in an ancestor.
- **`aiwg validate-metadata` no longer crashes with `ERR_MODULE_NOT_FOUND`** (#1001). Import path drift in `tools/cli/validate-metadata.mjs:11` — was importing `../../dist/plugin/metadata-validator.js`, but the TS build emits to `../../dist/src/plugin/metadata-validator.js`. One-line fix plus a regression test that parses the import statement and asserts it resolves to a real file on disk.
- **`aiwg use all` rule count off-by-many** — `countDeployedArtifacts` was counting `.md` files in the rules directory; with `deployIndexOnly: true`, only `RULES-INDEX.md` exists on disk, so it always returned 1; replaced with `countRules()` that parses `(N rules — ...)` section headers in RULES-INDEX files and sums across all indexes
- **`aiwg index build` hard-error on docs-only repos** — `codebase` graph (defaultBuild, scans `src/test/tools`) now skips with a warning when those directories don't exist; only errors when `--graph codebase` is explicitly requested (#658)
- **User-defined graphs not recognized via `--graph`** — `loadUserGraphConfigs` used `require()` which is undefined in ESM; replaced with static `import`; user graphs in `.aiwg/config.yaml` now load and validate correctly (#659)
- **`sdlc-accelerate` handler** — "No handler found" error; `SdlcAccelerateHandler` implemented
- **External agent loop startup crash** — `SemanticMemory` constructors received objects instead of path strings; loops always dead on arrival
- **`--dangerous` flag position** — was appended after prompt; moved before so it is treated as CLI flag
- **Codex model IDs** — `gpt-5.3-codex` aliases now map to gpt-5.4 canonical IDs (#590)
- **OpenCode 1.0.x adapter** — event-stream parsing updated; silent output drop fixed
- **Factory command injection** — `$ARGUMENTS` now injected at deploy time (#454)
- **`aiwg doctor` AIWG_ROOT resolution** — resolved from script location, not hardcoded path
- **`aiwg index` without `--graph`** — multi-graph architecture; stats/query/deps now work without flag (#425)
- **`ralph-external`, `ralph-memory`, `ralph-config` handlers** — three CLI commands had no registered handlers; all implemented
- **`aiwg use sdlc --provider hermes`** — unknown provider error; Hermes provider added
- **`commit-and-push`** — oversized prompt trimmed; local model documentation added (#436)
- **`sync.ts` unused variable warnings** — removed unused `providerResult` and `versionResult` assignments
- **Incorrect provider configs** — Hermes was listed as a spawnable binary (it is not; it is model-series-only accessible via Ollama or MCP); OpenCode's `promptPrefix` was missing `['run']`, causing invocations without the required subcommand
- **`CommandCategory` type** — added `'daemon'` variant; fixed missing categories in help order
- **`new-project` in skills catalog** — was not registered in `skills.manifest.json`; now correctly discoverable via `aiwg skills list`
- **OpenCode deployment** — stop deploying agents and commands to non-existent `.opencode/agent/` and `.opencode/command/` directories (#705)
- **Windsurf skill deployment** — implement native skill deployment; remove experimental label (#703)
- **Platform-resolver stale entries** — Factory, Warp, and Copilot corrected from one-level/unknown to deep-recursion per source-confirmed research (#702, #704)
- **CI test scope** — `test:ci` widened to run all non-inference tests (characterization, integration, smoke); only live inference UATs excluded; removed redundant "Full Test Visibility" CI job; `package-lock.json` synced
- **Manifest skill arrays** — 34 aiwg-utils skills and 7 RLM skills migrated from `commands[]` to `skills[]` in `manifest.json` (#706, #707)
- **Agent-loop addon** — renamed from `ralph/`; 5 missing skills registered; Wiggum terminology removed; `al`/`agent-loop` aliases added (#705)
- **Gitea reference leakage in user-facing docs** — `README.md` + `docs/install/non-interactive.md` + `docs/project-local/overview.md` + `docs/daemon-guide.md` pointed at internal `git.integrolabs.net` URLs; replaced with public `github.com/jmagly/*` equivalents. Internal CI documentation (`docs/contributing/ci-cd-secrets.md`, `docs/frameworks/sdlc-complete/token-security.md`) retains Gitea references as intended — that's where the CI runs.
- **`aiwg serve` WebSocket 404** — `createNodeWebSocket` does not exist in `@hono/node-server` v1.19.14; `try/catch` silently swallowed the import failure leaving `upgradeWebSocket = null`; all `/ws/sandbox/:id` connections returned 404; replaced with `setupWebSockets()` using native Node.js `upgrade` event + `ws` package `WebSocketServer({ noServer: true })` (#851)
- **`ws` package not installed for `aiwg serve`** — `ws` added to `optionalDependencies` and to the auto-install list run on first `aiwg serve` launch

### Internal

- New unit tests: 7 for `aiwg skill-lint` rubric (perfect/stub/no-triggers/agent-only/broken-YAML fixtures + threshold modes). Behavior-loader and concierge integration tests updated for canonical metadata.* shape.
- `.agents/` deployment directory is now gitignored, mirroring `.claude/` and `.codex/` (#949). 395 generated files removed from the index; regenerable via `aiwg use`.

[Unreleased]: https://github.com/jmagly/aiwg/compare/v2026.9.12...HEAD
[2026.9.12]: https://github.com/jmagly/aiwg/compare/v2026.9.11...v2026.9.12
[2026.9.11]: https://github.com/jmagly/aiwg/compare/v2026.9.10...v2026.9.11
[2026.8.26]: https://github.com/jmagly/aiwg/compare/v2026.8.25...v2026.8.26
[2026.8.25]: https://github.com/jmagly/aiwg/compare/v2026.8.20...v2026.8.25
[2026.8.20]: https://github.com/jmagly/aiwg/compare/v2026.8.19...v2026.8.20
[2026.8.10]: https://github.com/jmagly/aiwg/compare/v2026.8.9...v2026.8.10
[2026.6.2]: https://github.com/jmagly/aiwg/compare/v2026.6.1...v2026.6.2
[2026.6.1]: https://github.com/jmagly/aiwg/compare/v2026.6.0...v2026.6.1
[2026.6.0]: https://github.com/jmagly/aiwg/compare/v2026.5.13...v2026.6.0

## [2026.3.2] - 2026-03-04 – Service Release

| What changed                       | Why you care                                                                                                      |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **`--use-dev` delegates full CLI** | `aiwg` commands now run from local build — not just framework content, but all subcommands including `aiwg index` |
| **`aiwg index` multi-graph fixes** | `stats`, `query`, `deps` without `--graph` now work correctly across project + codebase graphs                    |
| **`--graph` flag documented**      | CLI reference updated with multi-graph architecture, `framework` graph usage, and new output format               |

### Fixed

- **`aiwg index stats` without `--graph`** failed with "No artifact index found" because `indexExists()` checked the legacy `.aiwg/.index/metadata.json` root path; all three stats/query/deps commands now check graph subdirectories first with legacy fallback
- **`aiwg index query` without `--graph`** same legacy-path bug — now searches across `project` + `codebase` graphs combined
- **`aiwg index deps` without `--graph`** same legacy-path bug — now merges dependency graphs from all project-local graphs
- **`--use-dev` only changed framework content source** — CLI commands still ran npm-installed code; now the entry point delegates all subcommands to the dev repo's `src/cli/facade.mjs`
- **`--use-dev` always pointed at npm package root** — now accepts an explicit path argument (`aiwg --use-dev /path/to/repo` or `aiwg --use-dev .`)

### Changed

- `aiwg index stats` without `--graph`: human-readable output shows each graph with a section header; JSON mode returns object keyed by graph name
- `aiwg index query` without `--graph`: searches across all project-local graphs, returns merged results
- `aiwg index deps` without `--graph`: merges dependency graphs from all project-local graphs before traversal
- `switchToDev()` validates that `src/cli/facade.mjs` exists in the target repo and prints CLI source path in confirmation output

### Added

- **Framework graph** (`--graph framework`): `aiwg index build --graph framework` indexes `agentic/code/` + `docs/` (1,625 artifacts); stored in `.aiwg/.index/framework/`
- **Multi-graph architecture documented** in `docs/cli-reference.md` — graph types table, `--graph` flag on all index subcommands, output structure, examples

---

## [2026.3.1] - 2026-03-03 – "Discovery & Durability" Release

| What changed                        | Why you care                                                                                    |
| ----------------------------------- | ----------------------------------------------------------------------------------------------- |
| **`aiwg index` subsystem**          | Agents can search, query deps, and inspect stats across `.aiwg/` artifacts                      |
| **Forensics agent gap-fills**       | 6 agents and 3 commands rewritten with full operational detail; 660-line integration test suite |
| **Color Palette addon**             | Standalone addon for accessible color palette generation with WCAG contrast checking            |
| **Ralph external crash resilience** | SnapshotManager API fixed, state cleanup, e2e tests with real process spawning                  |
| **`.aiwg/` tracked in git**         | Project artifacts version-controlled, excluded from npm/edge deploys                            |
| **Documentation accuracy sweep**    | 7 drift items fixed: agent counts, command totals, skill manifest gaps, Copilot path mismatch   |
| **`--model` blanket override**      | `aiwg use sdlc --model sonnet` overrides all agent model selections                             |
| **`--use-dev` testing flag**        | Point CLI at local repo checkout for framework development                                      |

### Added

- **`aiwg index` subsystem** — `build`, `query`, `deps`, `stats` subcommands for artifact discovery with multi-graph architecture, incremental builds, and JSON output
- **`artifact-discovery` rule** — agents must query the index before phase work and check deps before modifying artifacts
- **`artifact-lookup` skill** — natural language artifact search via `aiwg index` CLI
- **`aiwg cleanup-audit` command** — dead code analysis with `dead-code-analyzer` agent and `cleanup-audit` skill
- **`--model` blanket override** — `aiwg use sdlc --model sonnet` sets all agent model selections in one flag
- **`--use-dev` flag** — `aiwg --use-dev` points CLI at local repo for development testing
- **Color Palette addon** (`agentic/code/addons/color-palette/`) — 3 skills (color-palette, color-accessibility, color-trends), 2 templates, 1 rule
- **`.aiwg/` git tracking** — project artifacts version-controlled with npm/edge exclusion gates
- **Forensics integration tests** — 660-line test suite validating agent structure, manifest integrity, skill completeness, and cross-references
- **Ralph external e2e tests** — real process spawn tests with stub CLI and provider adapter fixtures
- **How AIWG Works guide** (`docs/how-it-works.md`) — plain-language explainer with research-grounded memory section
- **Mobile responsive CSS** for docsite template

### Changed

- **Forensics agents** — 6 agents rewritten with full operational procedures: acquisition-agent, container-analyst, log-analyst, network-analyst, persistence-hunter, triage-agent (#381-391)
- **Forensics commands** — 3 commands expanded: forensics-acquire, forensics-investigate, forensics-triage
- **Forensics skills** — 3 skills updated: container-forensics, evidence-preservation, log-analysis
- **Skills manifest** — added 12 missing entries (code-chunker, decompose-file, issue-driven-ralph, 9 regression-* skills); 20 → 32 total
- **Skill inventory** — SDLC skills 12 → 32 listed, total 53 → 75
- **CLAUDE.md** — command count 44 → 47, Ralph category 4 → 7, added ralph-external/memory/config
- **cli-reference.md** — agent count 35+ → 90, Ralph category 4 → 7, total 44 → 47
- **SDLC README** — agent count 70+ → 90
- **Multi-graph index architecture** — content type graphs, dependency graphs, incremental build support
- **`traceability-check` skill** — updated to use `aiwg index` for artifact lookup

### Fixed

- **`platform-paths.ts`** — Copilot commands path `.github/commands` → `.github/agents` to match JS provider behavior
- **Ralph external SnapshotManager** — API mismatch causing fatal path error during loop execution
- **Agent loop state cleanup** — completed loops now clean up state files automatically
- **Unused `basename` import** in ralph-launcher removed
- **CI `.aiwg/` exclusion** — added gates to build-plugins, ci, and npm-publish workflows

---

## [2026.3.0] - 2026-03-01 – "Model Sync" Service Release

| What changed                                  | Why you care                                                                                                                        |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Factory provider model IDs fixed**          | `aiwg use sdlc --provider factory` now deploys valid model IDs that Factory can resolve                                             |
| **All provider model configs updated to 4.6** | Claude, Factory, Windsurf, and shorthand mappings now reference `claude-opus-4-6`, `claude-sonnet-4-6`, `claude-haiku-4-5-20251001` |
| **Factory shorthand decoupled**               | `mapModel()` prefers `factory_shorthand` over shared `shorthand`, preventing future cross-provider drift                            |

### Fixed

- **`factory.mjs` DEFAULT_FACTORY_MODELS** — removed invalid `anthropic/` prefix and updated stale model IDs (`anthropic/claude-opus-4-20250514` → `claude-opus-4-6`, etc.) (Fixes #410)
- **`base.mjs` loadModelConfig() fallback** — replaced invalid IDs (`claude-opus-4-1-20250805`, `claude-haiku-3-5`) with current Factory-compatible IDs
- **`models.json` factory section** — updated from stale `claude-haiku-3-5` / `claude-opus-4-5-20251101` to current model IDs
- **`models.json` shorthand section** — updated shared shorthand mappings to current model IDs

### Changed

- **`models.json` claude + windsurf sections** — updated to Claude 4.6 model family
- **`factory.mjs` mapModel()** — now prefers `factory_shorthand` config key over shared `shorthand` for Factory-specific model resolution

---

## [2026.2.15] - 2026-02-28 – "Doc Site" Release

| What changed                    | Why you care                                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **docs.aiwg.io CI/CD pipeline** | Doc site builds and deploys automatically on every release tag via Gitea Actions                                   |
| **Doc site build validation**   | PRs and pushes that touch `docs/` trigger build checks to catch broken links early                                 |
| **Broken link remediation**     | 25 doc files fixed — relative links to source files replaced with absolute URLs that resolve on the published site |
| **Welcome page refresh**        | Landing page now showcases all 5 frameworks, 5 addons, and 8 platform targets                                      |

### Added

- **`docsite-build.yml` workflow** — validates doc site builds on push/PR to main/develop when `docs/**` changes; uses dbbuilder publisher with `strictLinks: true` for broken link detection
- **`docsite-deploy.yml` workflow** — builds and deploys doc site to docs.aiwg.io on `v*` tag push via SSH/rsync to integro-dev-004; includes build verification, SSH key management, and post-deploy checks
- **Reliability Patterns section** on welcome page — Agent Loop, Ensemble Validation, @-Mention Traceability
- **CLI Reference** quick link on welcome page

### Changed

- **Welcome page** — expanded from 3 pillars to full framework/addon showcase (SDLC Complete, Forensics Complete, Research Complete, Media/Marketing Kit, Media Curator, RLM, Voice Framework, Testing Quality, Writing Quality, UAT-MCP)
- **25 doc files** — replaced broken relative links (`../../agentic/`, `../../tools/`, `../../CHANGELOG.md`) with absolute GitHub URLs and `aiwg.io/changelog`
- **`docs/getting-started/prerequisites.md`** — fixed "Continue to Quick Start" link to point to `docs/quickstart.md`
- **`docs/overrides/index.html`** — converted search shortcut from `<span>` to accessible `<button>` element
- **`docs/overrides/styles.css`** — added `.shortcut-btn` styles for status bar interactivity
- **`docs/config.json`** — updated lead copy, expanded pillars to per-framework descriptions, added CLI Reference quick link

### Fixed

- **Root-level doc pages** — cleaned up and moved legal pages to proper locations

---

## [2026.2.14] - 2026-02-28 – "Forensics & Manageability" Release

| What changed                                   | Why you care                                                                                                             |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Forensics-complete DFIR framework**          | Full digital forensics lifecycle — 13 agents, 9 commands, 10 skills, Sigma hunting, evidence chain-of-custody            |
| **Codebase manageability tooling (#402-#407)** | Rules, commands, and skills to keep agent-generated code within context window limits                                    |
| **17 specialist agents + team compositions**   | Cloud platform experts (AWS/Azure/GCP), framework specialists (React, Django, Spring Boot), and 7 pre-built team configs |
| **UAT-MCP toolkit addon**                      | MCP-powered user acceptance testing with coverage tracking and structured test plans                                     |
| **Model optimization & prompting guides**      | 8 new documentation guides covering Claude, GPT, local models, hybrid architectures, and prompting techniques            |

### Added

- **Forensics-complete framework** (`agentic/code/frameworks/forensics-complete/`) — 13 DFIR agents (acquisition, memory, network, log, cloud, container, IOC, persistence, timeline, triage, recon, reporting, orchestrator), 9 investigation commands, 10 skills (linux-forensics, cloud-forensics, container-forensics, memory-forensics, evidence-preservation, sigma-hunting, ioc-extraction, log-analysis, supply-chain-forensics, target-profiling), 8 Sigma rule templates, 7 investigation templates, 4 enforcement rules (evidence-integrity, non-destructive, red-flag-escalation, volatility-order), 5 YAML schemas
- **Agent-friendly-code rule** (`rules/agent-friendly-code.md`) — quantitative thresholds (300 LOC warning, 500 error per file; 30/50 lines per function; 3/4 nesting depth) and 6 qualitative patterns for agent-processable code structure (#402)
- **Agent-generation-guardrails rule** (`rules/agent-generation-guardrails.md`) — runtime guardrails preventing agents from creating or enlarging files beyond agent-friendly limits; checks file size before writing (#405)
- **`/codebase-health` command** — scans source code, reports agent-readiness score (0-100), file size distribution, anti-pattern detection, actionable recommendations; supports text/JSON/markdown output and CI mode (#403)
- **`/complexity-gate` command** — CI-friendly pass/fail complexity enforcement with baseline mode for incremental adoption, `--changed-only` for pre-commit hooks, JSON output for pipeline parsing (#406)
- **`/decompose-file` skill** — guided source code splitting with dependency analysis, import rewiring, and test verification; 5-step workflow (Analyze → Plan → Execute → Rewire → Verify) (#404)
- **`/code-chunker` skill** — navigable structural maps of large files with function/class/block depth levels, map/JSON/tree output formats, and section-level navigation (#407)
- **17 specialist agents** — AI/ML Engineer, AWS/Azure/GCP Specialists, Blockchain Developer, Compliance Checker, Cost Optimizer, Data Engineer, Django Expert, Frontend Specialist, Kubernetes Expert, Migration Planner, Mobile Developer, Multi-Cloud Strategist, React Expert, Spring Boot Expert, Technical Debt Analyst
- **7 team compositions** (`teams/`) — pre-built agent team configurations for API development, full-stack, greenfield, maintenance, migration, and security review scenarios with role assignments and coordination patterns
- **UAT-MCP toolkit addon** (`agentic/code/addons/uat-mcp/`) — 2 agents (uat-planner, uat-executor), 3 commands (uat-generate, uat-execute, uat-report), 1 skill (uat-mode), 3 YAML schemas (uat-plan, uat-result, uat-coverage), 4 templates
- **Model optimization guides** (`docs/models/`) — Claude optimization, GPT optimization, local models, hybrid architectures
- **Prompting technique guides** (`docs/prompting/`) — chain-of-thought, context optimization, few-shot learning, role-based prompting

### Changed

- **README.md** — added forensics-complete and UAT-MCP to frameworks/addons tables; updated agent count to 85+; updated command count to 75+; updated CLI reference link to 42 commands; added codebase health examples to "See It In Action"
- **CLAUDE.md** — added forensics-complete to repository structure and key references
- **Rules manifest** — updated to 33 rules total (added agent-friendly-code and agent-generation-guardrails)
- **RULES-INDEX.md** — updated to 33 rules across 3 tiers (added 2 new SDLC HIGH rules)

### Fixed

- **README percentage claims** — removed hard percentage claims that lacked citation backing

---

## [2026.2.13] - 2026-02-26

| What changed                         | Why you care                                                                                   |
| ------------------------------------ | ---------------------------------------------------------------------------------------------- |
| **Site deploy on tag push (#355)**   | Pushing a version tag now auto-triggers an aiwg.io rebuild so the marketing site stays current |
| **Skill/command name collision fix** | Providers now prefer skills over commands when both share a name, preventing silent overwrites |

### Added

- **`notify-site.yml` workflow** — dispatches `aiwg.io` deploy on `v*` tag push, passing version and tag inputs via `AIWG_IO_DISPATCH_TOKEN`

### Fixed

- **Provider name collisions** — skill definitions now take precedence over commands when names collide during deployment

---

## [2026.2.12] - 2026-02-26 – "Doc Sync & Accelerate" Release

| What changed                             | Why you care                                                                                                    |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| **`aiwg doc-sync` command (#41)**        | Detect and fix documentation-code drift with 8 parallel auditors, cross-reference checks, and auto-fix patterns |
| **`aiwg sdlc-accelerate` command (#42)** | End-to-end SDLC ramp-up from idea to construction-ready with state machine pipeline and resume support          |
| **2 new skills**                         | `doc-sync` and `sdlc-accelerate` registered in skills manifest with trigger phrases                             |
| **Accelerate state schema**              | YAML-defined state machine for pipeline phase tracking with gate results                                        |
| **Construction Ready Brief template**    | Handoff artifact template for construction-ready projects                                                       |
| **Doc-sync auditor templates**           | Task definitions for 8 domain auditors and 4 cross-reference checks                                             |
| **Auto-fix patterns**                    | Concrete fix patterns for 5 auto-fixable drift categories with safety checks                                    |
| **24 integration tests**                 | Full test coverage for sdlc-accelerate entry points, phase resume, gate handling, state management, dry-run     |
| **HashiCorp references removed**         | All vendor-specific HashiCorp/Terraform/Vault references replaced with generic equivalents across 16 files      |
| **CLI reference accuracy**               | Command counts, categories, and totals corrected to match actual 42-command inventory                           |

### Added

- **`doc-sync` command** — bidirectional documentation-code synchronization with `code-to-docs`, `docs-to-code`, and `full` directions, parallel auditor dispatch, incremental scanning, and auto-fix with Ralph refinement
- **`sdlc-accelerate` command** — orchestrates intake → LOM gate → elaboration → ABM gate → construction prep → brief generation with `--from-codebase`, `--resume`, `--skip-to`, and `--dry-run` switches
- **`doc-sync` skill** (`agentic/code/frameworks/sdlc-complete/skills/doc-sync/SKILL.md`) — natural language trigger for documentation drift detection
- **`sdlc-accelerate` skill** (`agentic/code/frameworks/sdlc-complete/skills/sdlc-accelerate/SKILL.md`) — natural language trigger for SDLC pipeline acceleration
- **Accelerate state schema** (`agentic/code/frameworks/sdlc-complete/schemas/flows/accelerate-state.yaml`) — defines phase lifecycle, gate results, and decision tracking
- **Construction Ready Brief template** (`agentic/code/frameworks/sdlc-complete/templates/management/construction-ready-brief-template.md`) — structured handoff template with architecture, iteration plan, and risk sections
- **Auditor task templates** (`agentic/code/frameworks/sdlc-complete/templates/doc-sync/auditor-tasks.md`) — 8 Wave 1 domain auditors (cli-ref, extension-type, provider, skill, agent, config, readme, changelog) and 4 Wave 2 cross-reference checks
- **Auto-fix patterns** (`agentic/code/frameworks/sdlc-complete/templates/doc-sync/auto-fix-patterns.md`) — fix patterns for numeric claims, table entries, argument hints, broken links, and broken @-mentions
- **Integration tests** (`test/integration/sdlc-accelerate.test.ts`) — 24 tests covering command definition, entry point detection, phase resume, gate handling, state file management, and dry-run behavior

### Changed

- **Skills manifest** updated with `doc-sync` and `sdlc-accelerate` entries including trigger phrases
- **Skill inventory** (`docs/development/skill-inventory.md`) updated: SDLC Framework Skills count 8→10, total 53→55
- **CLI reference** (`docs/cli-reference.md`) corrected: Ralph commands 7→4, added Metrics (3), Documentation (1), SDLC Orchestration (1), Reproducibility (4) categories, total 36→42
- **CLAUDE.md** updated with doc-sync and sdlc-accelerate in CLI quick reference

### Fixed

- **HashiCorp vendor lock-in** — replaced all HashiCorp-specific references (Terraform, Vault, Consul, Packer) with generic equivalents across 16 files including agent definitions, security templates, deployment templates, legal templates, and toolsmith configs
- **CLI reference command counts** — total command count corrected from stale "40" to actual "42"; Ralph category corrected from 7 non-existent commands to actual 4
- **Duplicate plugin agents** — synced `plugins/sdlc/agents/` with framework source for cloud-architect, devops-engineer, and security-auditor

---

## [2026.2.11] - 2026-02-24 – "Service Verify"

Maintenance release: CI improvements for auto-creating Gitea releases on tag push, Codex SKILL.md YAML fixes.

---

## [2026.2.10] - 2026-02-22 – "Alt Platform Service"

Maintenance release: tracked agent sources for CI, alternative platform service verification.

---

## [2026.2.9] - 2026-02-15 – "Manifest Native" Release

| What changed                                  | Why you care                                                                                                               |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Provider normalization complete**           | All 8 providers now discover framework artifacts via manifests rather than provider-specific hardcoding                    |
| **Codex parity for research + media-curator** | Codex prompt and skill deployment now includes new framework components through the same discovery path as other providers |
| **Automatic framework onboarding**            | Adding a framework with a valid `manifest.json` is now enough for CLI discovery/deployment in provider flows               |
| **Less manual curation**                      | Provider modules were simplified and centralized around shared manifest-aware utilities                                    |

### Added

- `agentic/code/frameworks/research-complete/manifest.json` for explicit framework metadata and artifact entrypoints
- Manifest-driven framework discovery and mode resolution in shared provider utilities (`discoverFrameworks`, `getFrameworksForMode`, `collectFrameworkArtifacts`)
- Coverage updates in deployment tests to validate new framework/provider artifact paths and install behavior

### Changed

- Provider deployment logic normalized across Claude, Codex, Copilot, Cursor, Factory, OpenCode, Warp, and Windsurf
- Codex command prompt deployment now discovers framework command directories from framework manifests/mode selection
- Codex skill deployment now discovers framework skills from framework manifests/mode selection
- CLI/provider deployment plumbing refactored to reduce duplicated framework routing code

### Fixed

- Missing Codex deployment coverage for newly added framework components (research and media-curator)
- Gaps where framework additions required manual provider-by-provider updates instead of manifest-driven discovery

## [2026.2.8] - 2026-02-14 – "Full Catalog" Release

| What changed                       | Why you care                                                                                             |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **`aiwg use media-curator`**       | Media Curator framework now deployable as a standalone CLI target across all 8 providers                 |
| **`aiwg use research`**            | Research Complete framework now deployable as a standalone CLI target across all 8 providers             |
| **Complete provider list in help** | All 8 providers (claude, copilot, factory, codex, cursor, opencode, warp, windsurf) shown in `aiwg help` |
| **Documentation audit**            | Stale agent counts, deprecated CLI syntax, missing framework references all fixed                        |

### Added

- **`aiwg use media-curator`** — deploy Media Curator framework (6 agents, 9 commands, 9 skills) to any provider
- **`aiwg use research`** — deploy Research Complete framework (8 agents, 10 commands) to any provider
- Deployment blocks added to all 8 provider modules (claude, codex, copilot, cursor, factory, opencode, warp, windsurf)
- Workspace initialization for media-curator and research-complete in `base.mjs`
- Both frameworks included in `aiwg use all`

### Changed

- **Help text** updated with complete provider list — all 8 providers now shown (previously only 4)
- **`VALID_FRAMEWORKS`** expanded: `sdlc, marketing, media-curator, research, writing, general, all`
- **`help-generator.ts`** synced with `help.ts` for consistent provider display
- Updated `deploy-agents.mjs` mode documentation with new framework entries

### Fixed

- **Documentation audit** — updated README, CLAUDE.md, USAGE_GUIDE, sdlc-complete/README, development guide, and extensions overview:
  - Agent counts corrected from "50+" to "70+"
  - Deprecated `aiwg -deploy-agents` syntax replaced with `aiwg use` commands
  - Added media-curator and research-complete to framework tables and references
  - Platform count updated from 4 to 8
- **CalVer filename** — renamed `v2026.01.3-announcement.md` to `v2026.1.3-announcement.md` (no leading zeros)
- **Characterization test** — updated to match new provider format in help output

---

## [2026.2.7] - 2026-02-14 – "Media Curator" Release

| What changed                    | Why you care                                                                                                      |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **New media-curator framework** | Complete framework for AI-powered media archive management — 31 files across agents, commands, and skills         |
| **6 specialized agents**        | Discography analysis, source discovery, acquisition, quality assessment, metadata curation, completeness tracking |
| **9 commands + 9 skills**       | Full pipeline from artist analysis through multi-platform export                                                  |
| **Field-tested patterns**       | GAP-NOTE.md, opustags preference, production-context classification — proven on 94GB prototype                    |

### Added

**Media Curator Framework** (`agentic/code/frameworks/media-curator/`) — complete framework for intelligent media archive management:

- **6 agents**: discography-analyst, source-discoverer, acquisition-manager, quality-assessor, metadata-curator, completeness-tracker
- **9 commands**: analyze-artist, find-sources, acquire, tag-collection, check-completeness, assemble, curate, export, verify-archive
- **9 skills**: youtube-acquisition, archive-acquisition, audio-extraction, quality-filtering, metadata-tagging, cover-art-embedding, gap-documentation, integrity-verification, provenance-tracking
- **Config**: `defaults.yaml` with quality thresholds, acquisition settings, and 5 export profiles (Plex, Jellyfin, MPD, mobile, archival)
- **Docs**: overview, standards reference, user guide

Key capabilities:

- Multi-source acquisition (YouTube, Internet Archive, Bandcamp)
- Quality filtering with configurable accept/reject criteria
- MusicBrainz/Discogs metadata integration with opustags
- GAP-NOTE.md pattern for documenting and tracking missing content
- W3C PROV/PREMIS-compliant archive integrity verification
- Completeness scoring with gap analysis
- Multi-platform export for Plex, Jellyfin, MPD, mobile, and archival

Field-tested on Twenty One Pilots discography (1,109 files, 94GB).

Closes #75, #76, #77, #78, #79, #80, #81, #82, #83, #253

---

## [2026.2.6] - 2026-02-14

### Fixed

- Stabilize deployment-registration idempotency test on Node 18 — assertion now checks for no duplicate IDs rather than exact scan order equality

---

## [2026.2.5] - 2026-02-14 – "Lean Rules" Release

| What changed                      | Why you care                                                                       |
| --------------------------------- | ---------------------------------------------------------------------------------- |
| **Consolidated rules deployment** | Single `RULES-INDEX.md` replaces 31 individual rule files — ~95% context reduction |
| **Automatic cleanup**             | Old individually-deployed rule files removed on redeploy                           |
| **All 8 providers**               | Claude, Codex, Factory, Copilot, Cursor, OpenCode, Warp, Windsurf all updated      |

### Changed

**Consolidated Rules Deployment** (#334, #335-#341):

- Rules now deploy as a single `RULES-INDEX.md` file instead of 31 individual rule files
- ~95% context reduction: ~200-line index replaces ~9,321 lines of bulk content
- Index contains 2-3 sentence summaries per rule with @-links to full rule files
- Rules organized by tier (core/sdlc/research) and enforcement level (critical/high/medium)
- Quick Reference table maps 11 task types to relevant rules
- Old individually-deployed rule files are automatically cleaned up on redeploy
- All 8 providers updated: Claude, Codex, Factory, Copilot, Cursor, OpenCode, Warp, Windsurf
- Rules manifest bumped to v2.0.0 with consolidation metadata
- Fallback: if RULES-INDEX.md is missing, providers fall back to individual file deployment

### Added

- `RULES-INDEX.md` — consolidated rules index with summaries and @-links for all 31 rules
- 6 new functions in `base.mjs`: `loadRulesManifest`, `groupRulesByTier`, `groupByEnforcement`, `getRulesIndexPath`, `generateConsolidatedRulesContent`, `cleanupOldRuleFiles`
- 31 unit tests for consolidated rules functions
- 7 integration tests for consolidated rules deployment and cleanup

**Migration**: Run `aiwg use sdlc` (or your framework) to redeploy. Old individual rule files in target directories are automatically replaced.

---

## [2026.2.4] - 2026-02-09 – "Issue Thread" Release

| What changed                         | Why you care                                                                             |
| ------------------------------------ | ---------------------------------------------------------------------------------------- |
| **`/address-issues` command**        | Issue-thread-driven agent loops with 2-way human-AI collaboration via issue comments     |
| **Context window budget**            | Configure `AIWG_CONTEXT_WINDOW` to control parallel subagent limits on local/GPU systems |
| **`--interactive` and `--guidance`** | Standard AIWG parameters for discovery prompts and upfront direction                     |

### Added

**Issue-Driven Agent Loop** (#333):

- New `/address-issues` command for systematically working through open issues using issue threads as the collaboration surface
- 3-step cycle protocol per issue: work → post structured status comment → scan thread for human feedback
- Thread scanning classifies human comments (feedback, question, approval, correction) and responds substantively
- Multi-issue strategies: sequential (default), batched (related issues), parallel (independent)
- `--interactive` mode: discovery questions before starting, pause between issues for go/no-go
- `--guidance` mode: upfront text direction to tailor prioritization without interactive prompts
- `--branch-per-issue`, `--max-cycles`, `--filter`, `--all-open`, `--provider` parameters
- Issue tracker support: Gitea (MCP tools) and GitHub (`gh` CLI)
- New skill at `agentic/code/frameworks/sdlc-complete/skills/issue-driven-ralph/SKILL.md`
- New command at `agentic/code/frameworks/sdlc-complete/commands/address-issues.md`
- Natural language triggers: "address the open issues", "tackle issue 17", "work on the bug backlog", etc.
- 12 NL phrase mappings added to `docs/simple-language-translations.md`
- Design document at `.aiwg/planning/issue-driven-ralph-loop-design.md`

**Context Window Budget Configuration**:

- New `context-budget.md` rule in `agentic/code/addons/aiwg-utils/rules/` (deploys to all 8 platforms)
- Users set `AIWG_CONTEXT_WINDOW: <tokens>` in CLAUDE.md team directives to declare context budget
- Parallel subagent limits auto-scale: `max_parallel = max(1, floor(context_window / 50000))` capped at 20
- Lookup table: ≤64k→1-2 agents, 65-128k→2-4, 129-256k→4-8, 257-512k→8-12, >512k→12-20
- Compaction guidance: tighter budgets prefer sequential batches, smaller subagent tasks
- Updated `subagent-scoping.md` Rule 7 to reference context budget instead of hardcoded values
- Commented-out `AIWG_CONTEXT_WINDOW` directive added to CLAUDE.md team directives section

---

## [2026.2.3] - 2026-02-09 – "Deep Context" Release

| What changed              | Why you care                                                    |
| ------------------------- | --------------------------------------------------------------- |
| **RLM addon**             | Process 10M+ tokens through recursive sub-agent decomposition   |
| **Daemon mode**           | Background file watching, cron scheduling, IPC, tmux management |
| **Messaging subsystem**   | Bidirectional Slack, Discord, and Telegram bot integration      |
| **CLI addon support**     | `aiwg use rlm` — addons are now first-class CLI targets         |
| **Copilot RLM artifacts** | RLM agents, skills, and rules deploy to GitHub Copilot          |

### Added

**RLM Addon — Recursive Language Model Processing** (#321, #322-#329, #331):

- New addon at `agentic/code/addons/rlm/` implementing recursive context decomposition based on REF-089 (Zhang et al., 2026)
- 4 RLM agents: `rlm-orchestrator`, `rlm-chunk-processor`, `rlm-aggregator`, `rlm-quality-validator`
- 3 RLM commands: `/rlm-query`, `/rlm-batch`, `/rlm-status`
- 1 RLM skill: `rlm-mode` — detects large-scale operations and routes to RLM processing
- 2 RLM rules: `rlm-context-management`, `rlm-subagent-scoping`
- 5 RLM schemas: `rlm-config.yaml`, `rlm-chunk.yaml`, `rlm-result.yaml`, `rlm-cost.yaml`, `rlm-manifest.yaml`
- 2 RLM docs: `README.md`, `rlm-patterns.md`
- Deploy via `aiwg use rlm` or included automatically with `aiwg use sdlc` bundled addons
- GitHub Copilot deployment: `.github/agents/rlm-*.yaml`, `.github/skills/rlm-mode/`, `.github/copilot-rules/rlm-context-management.md`

**Daemon Mode** (#312):

- Background daemon with file watching and cron-based task scheduling
- IPC client/server for inter-process communication between daemon and CLI
- Agent supervisor for managing long-running agent processes
- Task store for persistent task queue management
- REPL chat for interactive daemon sessions
- Tmux manager for terminal multiplexing integration
- Automation engine for event-driven workflow triggers
- Full documentation at `docs/daemon-guide.md`

**Messaging Subsystem** (#313):

- Bidirectional chat handler supporting two-way conversations with AI agents
- Slack, Discord, and Telegram bot adapters with unified interface
- Base adapter improvements for consistent message handling across platforms
- Hub chat wiring for routing messages between adapters and agents
- Typed message system with structured message types
- Full documentation at `docs/messaging-guide.md`

**CLI Addon Support** (#328):

- `aiwg use rlm` — addons are now first-class targets alongside frameworks
- `VALID_ADDONS` and `ADDON_PATHS` constants in use handler for addon discovery
- Updated CLI help text, command definitions, and extension metadata
- Updated characterization tests for addon-aware error messages

### Fixed

- **Characterization test assertions** — Updated CLI router tests to match addon-aware error messages ("Framework or addon name required", "Unknown target")

---

## [2026.2.2] - 2026-02-08

### Fixed

- **glob dependency** - Updated from 11.x to 13.x to resolve deprecation warning and security vulnerabilities
- **Automated npm publishing** - CI now publishes to both Gitea and public npmjs.org on tag push using separate `NPMJS_TOKEN` secret (granular access token bypasses 2FA)

---

## [2026.2.0] - 2026-02-08 – "Universal Deploy" Release

| What changed                    | Why you care                                                                       |
| ------------------------------- | ---------------------------------------------------------------------------------- |
| **Universal deployment**        | All 8 providers now receive all 4 artifact types (agents, commands, skills, rules) |
| **External agent loop**         | Crash-resilient iterative task execution across sessions (6-8 hours)               |
| **Research framework**          | 8 specialized research agents, 10 commands, 8 templates                            |
| **Rules as artifact type**      | Deployable enforcement rules propagate to all platforms                            |
| **Agent persistence**           | Anti-laziness detection, HITL gates, cross-loop learning                           |
| **Regression testing**          | Automated regression detection integrated across SDLC                              |
| **Unified extension system**    | Complete Phase 4 with hooks, dynamic discovery, registry                           |
| **GitHub Copilot full support** | Rules and skills deploy alongside agents and commands                              |
| **Test consolidation**          | 31.7% test reduction (3,837 → 2,619) with zero coverage loss                       |
| **Research-first rules**        | Agents must research before decisions, parse instructions before acting            |

### Added

**Universal Deployment Architecture**:

- All 8 providers (Claude, Codex, Copilot, Cursor, Factory, OpenCode, Warp, Windsurf) now receive all 4 artifact types
- 32 provider × artifact combinations supported with per-provider support levels (`native`, `conventional`, `aggregated`)
- Provider implementations refactored for consistent deploy paths across `tools/agents/providers/*.mjs`
- ADR documented at `.aiwg/architecture/adr-universal-provider-deployment.md`

**Rules as Deployable Artifact Type**:

- Rules are now a first-class deployable artifact alongside agents, commands, and skills
- Core enforcement rules (no-attribution, token-security, versioning, citation-policy, anti-laziness, executable-feedback, failure-mitigation) deploy to all providers
- Content-injection platforms (Copilot, Windsurf) receive rules injected into their context files
- Discrete-file platforms (Claude, Codex, Cursor, Factory, OpenCode, Warp) receive individual rule files

**Zero AI Attribution Enforcement**:

- New `no-attribution.md` rule enforced across all 8 platforms
- No `Co-Authored-By`, `Generated with`, or tool branding in any output
- `aiwg use` and `aiwg regenerate` include no-attribution conventions for every platform

**GitHub Copilot Full Integration**:

- Rules deployed to `.github/copilot-rules/` directory
- Skills deployed to `.github/skills/` directory
- Commands converted to YAML agent format in `.github/agents/`
- Complete parity with other providers

**Research-First and Instruction-Following Rules**:

- `research-before-decision.md` - HIGH enforcement rule requiring research before technical decisions
- `instruction-comprehension.md` - HIGH enforcement rule requiring instruction parsing before acting
- 7th thought type added to thought protocol: Research 🔬
- NL router updated with research, planning, and clarification routing patterns
- Simple language translations document at `docs/simple-language-translations.md`

**External Agent Loop - Crash-Resilient Task Execution**:

- **`/ralph-external` command** - External supervisor for long-running sessions (6-8 hours)
  - Wraps Claude Code sessions with crash recovery and cross-session persistence
  - Pre/post session snapshots capture git status, .aiwg state, file hashes
  - Periodic checkpoints during session (configurable interval, default 30 min)
  - Two-phase state assessment: Orient → Generate continuation prompts
  - Comprehensive output capture: stdout, stderr, session transcript, parsed events
- **`/ralph-external-status`** and **`/ralph-external-abort`** commands
- **4-layer intelligent control system** (Epic #26):
  - Layer 1: Loop Lifecycle (initialization, iteration, termination)
  - Layer 2: Intelligent Control (memory, analytics, early stopping, best output)
  - Layer 3: Cross-Task Learning (similar task detection, strategy transfer)
  - Layer 4: Multi-Loop Management (concurrent loops, dashboard, monitoring)
- **Multi-provider support** with `--provider` flag (claude, codex)
  - Provider adapter pattern with capability-based degradation
  - Model mapping: opus→gpt-5.3-codex, sonnet→codex-mini-latest, haiku→gpt-5-codex-mini
- **Research-backed options** (REF-015, REF-021):
  - `--memory <n|preset>` - Memory capacity with presets: simple(1), moderate(3), complex(5), maximum(10)
  - `--cross-task` / `--no-cross-task` - Cross-task learning from past loops
  - `--no-analytics`, `--no-best-output`, `--no-early-stopping`
- **Multi-loop state management** with monitoring dashboard
- **Security and safety guide** at `docs/ralph-external/security-safety.md`
- State directory: `.aiwg/ralph-external/` with full iteration history

**Research Framework**:

- 8 specialized research agents (Quality Assessor, Citation Verifier, Writing Validator, Prompt Optimizer, Content Diversifier, etc.)
- 10 research commands (`/verify-citations`, `/grade-report`, `/citation-check`, `/corpus-health`, etc.)
- 8 research templates (frontmatter, quality assessment, evidence review)
- GRADE evidence quality assessment workflow
- W3C PROV-compliant provenance tracking with `prov-record.yaml` schema
- Citation verification workflow ensuring no fabricated references
- Research corpus with papers, findings, and topic syntheses

**Agent Persistence and Anti-Laziness**:

- HITL gate integration with comprehensive test suite
- Cross-loop learning between Ralph iterations
- Laziness Detection agent analyzing actions for test deletion, skip patterns, feature removal
- Recovery Orchestrator coordinating PAUSE→DIAGNOSE→ADAPT→RETRY→ESCALATE protocol
- Progress Tracker monitoring iterative task progress with regression detection
- Prompt Reinforcement Agent injecting anti-laziness directives at strategic points
- Avoidance pattern catalog at `agentic/code/addons/persistence/patterns/avoidance-catalog.yaml`

**Regression Testing Capability**:

- Regression Analyst agent for detecting behavioral changes between versions
- Advanced regression detection skills
- Integration across SDLC commands for continuous regression monitoring
- Automation and cross-task learning for regression patterns

**Unified Extension System (Phase 4)**:

- Complete implementation of unified extension registry (`src/extensions/registry.ts`)
- All 10 extension types: agent, command, skill, hook, tool, mcp-server, framework, addon, template, prompt
- Dynamic discovery and capability-based semantic search
- Hooks as first-class extension type with lifecycle event handling
- 40 CLI commands with full TypeScript type definitions
- Legacy router removed in favor of unified command dispatch

**Thought Protocols and Agent Enhancements**:

- 7 thought types standardized: Goal 🎯, Research 🔬, Progress 📊, Extraction 🔍, Reasoning 💭, Exception ⚠️, Synthesis ✅
- Few-shot examples required for all agent definitions (2-3 per agent)
- New specialized agents: Regression Analyst, Laziness Detector, Recovery Orchestrator, Progress Tracker, Prompt Reinforcement Agent
- Memory frontmatter for Claude Code feature adoption
- Agent persistence integration with reflection memory

**Schema and Framework Wiring**:

- 67 schemas moved from `.aiwg/` to `agentic/code/` (framework source, not project output)
- 43/43 schema coverage achieved across all SDLC components
- Cost and reproducibility schemas wired to CLI commands
- Reflexion episodic memory wired into Ralph addon
- Tree-of-Thought architecture pattern implementation
- Executable feedback loop pattern implementation

**Documentation**:

- AIWG Development Guide at `docs/development/aiwg-development-guide.md`
- Claude Code features analysis and reference documentation
- Hook patterns, disk output conventions, and skills unification docs
- Comprehensive Epic #26 Ralph documentation
- Integration guides updated for all 8 providers
- Simple language translations for natural language routing

### Changed

- **Model configurations** updated to latest versions across all providers
- **Framework registry tracking** - `.aiwg/frameworks/` now tracked for installation state
- **AIWG framework context** - Added dogfooding explanation to CLAUDE.md
- **Ralph addon** reorganized: Ralph-specific components moved from `sdlc-complete` to dedicated `ralph` addon
- **NL router** expanded with research, planning, and clarification routing patterns
- **Thought protocol** expanded from 6 to 7 thought types (added Research 🔬)
- **Rules manifest** expanded with 2 new core-tier HIGH-enforcement rules

### Fixed

- **Ralph-external race condition** - Async provider registration now properly awaited before `createProvider()` calls
- **TypeScript compilation errors** - All Platform record types updated with `opencode` and `warp` entries
- **Docker CI compatibility** - Skip tsx-dependent integration tests in Docker environment
- **CLI flag parsing** - Resolved test failures for command-line argument handling
- **Flaky timing tests** - Relaxed duration assertions in workspace-migrator and security-validator tests
- **Agent deduplication** - Check agent IDs instead of registry size for proper dedup detection
- **REF number collisions** - Fixed duplicate research reference numbering
- **`.aiwg/` boundary documentation** - Clarified framework source vs project output distinction

### Removed

- **Markdown lint CI job** - Removed from Gitea CI pipeline (was non-blocking, framework content never conforms to strict lint rules)
- **Legacy CLI router** - Replaced by unified extension system
- **Priority command filtering** - All commands from core addons deploy without filtering

### Refactored

- **Test suite consolidation** - Reduced from ~3,837 to ~2,619 tests (31.7% reduction) with zero coverage loss using `for`/`forEach` inside single `it()` blocks instead of `test.each`/`it.each`
- **158 research issues filed** and classified for tracking implementation work
- **Schema organization** - All schemas now live in framework source (`agentic/code/`) not project output (`.aiwg/`)

---

## [2026.1.7] - 2026-01-14 – "Deploy All Commands" Release

| What changed                   | Why you care                                                                    |
| ------------------------------ | ------------------------------------------------------------------------------- |
| **Removed priority filtering** | ALL commands now deploy (not just a curated subset)                             |
| **aiwg-utils commands work**   | `aiwg-regenerate*`, `devkit-*`, `mention-*` commands now deploy to Codex/Cursor |

### Fixed

**Command Deployment**:

- Removed `PRIORITY_COMMANDS` filtering from `deploy-prompts-codex.mjs`
- Removed `PRIORITY_COMMANDS` filtering from `deploy-rules-cursor.mjs`
- Core addons (with `core: true` or `autoInstall: true`) now deploy ALL commands
- The `aiwg-utils` addon now deploys all 30 commands including:
  - `aiwg-regenerate*` (context regeneration)
  - `devkit-*` (scaffolding)
  - `mention-*` (traceability)
  - `workspace-*` (maintenance)

---

## [2026.1.6] - 2026-01-14 – "Complete Addon Discovery" Release

| What changed                 | Why you care                                                  |
| ---------------------------- | ------------------------------------------------------------- |
| **Complete addon discovery** | ALL deployment scripts now discover addons dynamically        |
| **Codex commands fixed**     | `~/.codex/prompts/` now includes Ralph and all addon commands |
| **Cursor rules fixed**       | `.cursor/rules/` now includes addon commands                  |
| **Warp/Windsurf fixed**      | WARP.md and standalone scripts include all addons             |
| **Versioning docs**          | Clear CalVer documentation prevents npm update failures       |

### Fixed

**Complete Addon Discovery Across All Tools**:

- `tools/commands/deploy-prompts-codex.mjs` - Codex prompts now discover addon commands
- `tools/rules/deploy-rules-cursor.mjs` - Cursor rules now discover addon commands
- `tools/warp/setup-warp.mjs` - Warp WARP.md now includes addon agents/commands
- `tools/agents/deploy-windsurf.mjs` - Standalone Windsurf script now discovers addons

### Added

**Versioning Documentation**:

- `docs/contributing/versioning.md` - Comprehensive CalVer guide
- `.claude/rules/versioning.md` - AI agent enforcement rules
- Updated CLAUDE.md with correct version format examples

**CalVer Format**: `YYYY.M.PATCH` (no leading zeros!)

- Correct: `2026.1.6`, `2026.12.0`
- Wrong: `2026.01.6` (npm rejects leading zeros)

---

## [2026.1.5] - 2026-01-14 – "Dynamic Addon Discovery" Release

| What changed                | Why you care                                                  |
| --------------------------- | ------------------------------------------------------------- |
| **Dynamic addon discovery** | All providers now automatically pick up new addons like Ralph |
| **No more hardcoded paths** | New addons work across all 8 providers without code changes   |
| **Ralph addon support**     | Agent loop agents, commands, and skills now deploy everywhere |

### Fixed

**Addon Discovery for All Providers** (Issue #22):

- **Dynamic Addon Discovery** - All providers now automatically discover and deploy all addons
  - Previously, providers hardcoded specific addons (writing-quality, aiwg-utils)
  - New addons like Ralph were not deployed because they weren't in the hardcoded list
  - Now uses `getAddonAgentFiles()`, `getAddonCommandFiles()`, `getAddonSkillDirs()` from base.mjs

- **Updated Providers**:
  - `claude.mjs` - Now discovers all addons dynamically
  - `codex.mjs` - Now discovers all addons dynamically
  - `copilot.mjs` - Now discovers all addons dynamically
  - `opencode.mjs` - Now discovers all addons dynamically
  - `factory.mjs` - Now discovers all addons dynamically
  - `windsurf.mjs` - Now discovers all addons dynamically

### Added

**Addon Discovery Functions in base.mjs**:

- `discoverAddons(srcRoot)` - Discovers all addons from `agentic/code/addons/` with manifests
- `getAddonAgentFiles(srcRoot, excludeAddons)` - Gets all agent files from all addons
- `getAddonCommandFiles(srcRoot, excludeAddons)` - Gets all command files from all addons
- `getAddonSkillDirs(srcRoot, excludeAddons)` - Gets all skill directories from all addons
- `getAddonFiles(srcRoot, options)` - Combined function for all addon files

### Addons Now Auto-Discovered

All addons in `agentic/code/addons/` are now automatically deployed:

- aiwg-evals, aiwg-hooks, aiwg-utils
- context-curator, testing-quality, voice-framework, writing-quality
- guided-implementation, ralph, droid-bridge, star-prompt

---

## [2026.01.4] - 2026-01-14 – "Provider File Locations Fix" Release

| What changed                        | Why you care                                                                        |
| ----------------------------------- | ----------------------------------------------------------------------------------- |
| **Provider deployment fixes**       | `aiwg use --provider X` now correctly places files in provider-specific directories |
| **Codex home directory paths**      | Codex prompts/skills deploy to `~/.codex/` (home) not project directory             |
| **Cursor rules location**           | Cursor rules now deploy to `.cursor/rules/` not project root                        |
| **CLI addon provider pass-through** | `--provider` flag now correctly propagates to addon deployments                     |
| **Dead code removal**               | Removed 115 lines of unreachable Windsurf code from deploy-agents.mjs               |
| **Comprehensive test suite**        | New `provider-file-locations.test.ts` validates all 8 providers                     |

### Fixed

**Provider File Location Issues** (Issue #21):

- **CLI `handleUse()`** - Now passes `--provider` to addon deployments (aiwg-utils, ralph)
  - Previously, addons always deployed to Claude Code format regardless of `--provider`
  - Now correctly creates provider-specific directories (`.codex/`, `.factory/`, etc.)

- **Codex Provider** - Fixed command/skill deployment paths
  - Prompts now deploy to `~/.codex/prompts/` (home directory)
  - Skills now deploy to `~/.codex/skills/` (home directory)
  - Previously incorrectly deployed to project directory

- **Cursor Provider** - Fixed rules deployment path
  - Rules now deploy to `<project>/.cursor/rules/`
  - Previously deployed `.mdc` files directly to project root
  - Script now treats `--target` as project root and appends `.cursor/rules/`

- **Dead Code Removal** - Removed unreachable Windsurf code from `deploy-agents.mjs`
  - 115 lines of code that checked `if (provider === 'windsurf')` never executed
  - Provider was an object, not a string, so condition was always false

### Added

**Provider Deployment Test Suite**:

- New `test/integration/provider-file-locations.test.ts`
  - Tests all 8 providers: claude, codex, factory, copilot, cursor, opencode, warp, windsurf
  - Validates correct directory creation for each provider
  - Validates no forbidden paths (e.g., no `.claude/` when using codex)
  - Validates correct file extensions per provider
  - Tests `aiwg use --provider` CLI integration

### Provider File Locations Reference

| Provider | Project Directories                                       | Home Directories                        | Root Files                    |
| -------- | --------------------------------------------------------- | --------------------------------------- | ----------------------------- |
| Claude   | `.claude/agents/`, `.claude/commands/`, `.claude/skills/` | -                                       | -                             |
| Codex    | `.codex/agents/`                                          | `~/.codex/prompts/`, `~/.codex/skills/` | -                             |
| Factory  | `.factory/droids/`, `.factory/commands/`                  | -                                       | -                             |
| Copilot  | `.github/agents/`                                         | -                                       | -                             |
| Cursor   | `.cursor/rules/`                                          | -                                       | -                             |
| OpenCode | `.opencode/agent/`, `.opencode/command/`                  | -                                       | -                             |
| Warp     | -                                                         | -                                       | `WARP.md`                     |
| Windsurf | `.windsurf/workflows/`                                    | -                                       | `AGENTS.md`, `.windsurfrules` |

---

## [2026.01.3] - 2026-01-13 – "Agent Loop & Issue Management" Release

| What changed                   | Why you care                                                                     |
| ------------------------------ | -------------------------------------------------------------------------------- |
| **Agent Loop**                 | Iterative AI task execution - "iteration beats perfection" methodology           |
| **--interactive & --guidance** | All commands now support interactive mode and custom guidance                    |
| Unified issue management       | Create, update, list, sync issues across Gitea/GitHub/Jira/Linear or local files |
| Issue auto-sync                | Commits with "Fixes #X" automatically update and close issues                    |
| Token security patterns        | Secure token loading via env vars and files, never direct access                 |
| Vendor-specific regenerate     | 30-40% smaller context files, only loads relevant platform commands              |
| Man page support               | `man aiwg` works after npm global install                                        |

### Added

**Agent Loop - Iterative AI Task Execution**:

- **`/ralph` command** - Execute tasks iteratively until completion criteria met
  - Parse task definition and verification criteria
  - Execute → Verify → Learn → Iterate cycle
  - Errors become learning data, not session-ending failures
  - Configurable max iterations and timeout
- **`/ralph-status`** - Check status of current or previous agent loop
- **`/ralph-resume`** - Resume interrupted loop from last checkpoint
- **`/ralph-abort`** - Abort running loop and optionally revert changes
- **Ralph addon** (`agentic/code/addons/ralph/`):
  - Complete methodology documentation
  - Loop state persistence in `.aiwg/ralph/`
  - Completion reports with iteration history
- **Natural language triggers**: "ralph this", "loop until", "keep trying until"
- Philosophy: "Iteration beats perfection" - inspired by iterative agent loop methodology

**Command Enhancements**:

- **`--interactive` flag** - All commands now support interactive mode
  - Asks clarifying questions before execution
  - Validates assumptions with user
  - Gathers preferences for ambiguous choices
- **`--guidance <text>` flag** - Provide custom guidance to tailor command behavior
  - Pass project-specific context
  - Override default behaviors
  - Focus on specific aspects of the task
- **Man page** - `man aiwg` now works after `npm install -g aiwg`

**Gap Analysis & Guided Implementation**:

- **`/gap-analysis` command** - Unified gap analysis with natural language routing
- **Guided implementation addon** (`agentic/code/addons/guided-implementation/`):
  - Iteration control for complex implementations
  - Step-by-step guidance with checkpoints
  - REF-004 MAGIS reference integration

**Droid Bridge MCP Integration**:

- **`droid-bridge` addon** - MCP integration for Claude Desktop and other MCP clients
- Bridge between agentic framework and MCP protocol
- Enables AIWG agents in MCP-compatible environments

**Issue Management System** (Issues #16, #17):

- **`/issue-create`** - Create issues with multi-provider support:
  - Gitea (MCP tools), GitHub (gh CLI), Jira (REST API), Linear (GraphQL)
  - Local fallback to `.aiwg/issues/` when no provider configured
  - Config via `.aiwg/config.yaml` or CLAUDE.md
- **`/issue-update`** - Update issue status, assignee, labels, add comments
- **`/issue-list`** - List and filter issues by status, label, assignee
- **`/issue-sync`** - Detect issue refs in commits ("Fixes #X", "Closes #X")
- **`/issue-close`** - Close issues with completion summary
- **`/issue-comment`** - Add structured comments using templates
- **Issue comment templates**:
  - `task-completed.md` - Completion summary with deliverables
  - `feedback-needed.md` - Request review with specific questions
  - `blocker-found.md` - Blocker notification with impact assessment
  - `progress-update.md` - Status update with metrics
- **`issue-auto-sync` skill** - Post-commit automation for issue updates

**Token Security** (Issue #18):

- **Security addon** (`agentic/code/addons/security/`):
  - `secure-token-load.md` - Patterns for secure token loading
  - Single-line, heredoc, and environment variable patterns
- **Token loading priority**: Environment variables → Secure files → Vault
- **Token security rules** (`.claude/rules/token-security.md`):
  - Never hard-code tokens
  - Never pass tokens as command arguments
  - Use heredoc for multi-line operations
  - Enforce file permissions (mode 600)
- Updated DevOps Engineer and Security Auditor agents with security guidance
- Comprehensive documentation at `docs/token-security.md`

**Vendor-Specific Regenerate** (Issue #19):

- **Vendor detection** (`docs/vendor-detection.md`):
  - Claude Code: CLAUDE.md, .claude/ directory
  - GitHub Copilot: copilot-instructions.md, .github/agents/
  - Cursor: .cursor/ directory
  - Windsurf: WARP.md
- **Regenerate base template** (`templates/regenerate-base.md`):
  - Common structure for all regenerate commands
  - Vendor-specific section placeholders
- **Context reduction**: 30-40% smaller files by platform filtering
- Only inline ~15-20 most-used commands/agents per vendor
- Full catalogs linked instead of inlined

**Star Prompt Addon** (Issue #14):

- **`star-prompt` addon** (`agentic/code/addons/star-prompt/`):
  - Tasteful "Yes, star the repo" / "No thanks" prompt
  - Auto-star via `gh api -X PUT /user/starred/jmagly/ai-writing-guide`
  - Fallback to manual link if gh CLI unavailable
- Integrated into all intake and regenerate commands
- Non-intrusive, shown only once per command

### Changed

- Consolidated `/ticket-*` commands to `/issue-*` for git ecosystem consistency
- Renamed `ticketing-config.md` to `issue-tracking-config.md`
- Changed `.aiwg/tickets/` to `.aiwg/issues/` for local tracking
- Updated command manifests with new issue commands

### Fixed

- Standardized terminology across SDLC framework (issue vs ticket)

---

## [2026.01.0] - 2026-01-07 – "CalVer Migration" Release

| What changed        | Why you care                                              |
| ------------------- | --------------------------------------------------------- |
| CalVer versioning   | Version now reflects release date (YYYY.M.PATCH)          |
| Addon directory fix | Claude provider correctly handles addon-style directories |

### Changed

- **CalVer versioning**: Migrated from SemVer (0.x.x, 2024.12.x) to pure CalVer (2026.01.x)
- Version format: `YYYY.M.PATCH` where PATCH resets each month (no leading zeros)

### Fixed

- **Addon directory deployment**: Claude provider now supports addon-style directory structures during deployment

---

## [2024.12.5] - 2025-12-13 – "Flexible Models & Terminal Docs" Release

| What changed             | Why you care                                                 |
| ------------------------ | ------------------------------------------------------------ |
| Terminal docs site       | CLI-style documentation with full-text search and themes     |
| Smithing Framework       | Create agents, skills, commands, and MCP servers dynamically |
| Windsurf provider        | Deploy to Windsurf IDE                                       |
| Flexible model selection | Override models per tier when deploying agents               |
| Filter-based deployment  | Deploy only specific agents by pattern or role               |
| Persistent model config  | Save model preferences for future deployments                |

### Added

**Terminal Documentation Site**:

- **CLI-style console** - Search and navigate via command input
- **Full-text search** - Search all documentation content with highlighting via dbbuilder integration
- **Log entry format** - Content displayed as categorized terminal log entries
- **Three themes** - Dark, Light (OS/2 Warp inspired cream palette), and Matrix
- **Clickable search results** - All results displayed as navigable links
- **Keyboard shortcuts** - `?` help, `/` search, `t` theme, `gg` top, `G` bottom
- Console commands: `help`, `search <query>`, `theme`, `clear`, `home`

**Smithing Framework** (Preview):

- **ToolSmith** - Create MCP tools from specifications
- **MCPSmith** - Build complete MCP servers with Docker support
- **AgentSmith** - Generate specialized agents from descriptions
- **SkillSmith** - Create Claude Code skills
- **CommandSmith** - Build slash commands
- Located in `agentic/code/frameworks/sdlc-complete/agents/smiths/`

**Windsurf Provider**:

- New experimental provider for Windsurf IDE
- `aiwg use sdlc --provider windsurf`
- Provider modularization refactor for cleaner multi-provider architecture

**Flexible Model Selection** (PR #73):

- **`--reasoning-model <name>`** - Override model for opus-tier agents (architecture, analysis)
- **`--coding-model <name>`** - Override model for sonnet-tier agents (implementation, review)
- **`--efficiency-model <name>`** - Override model for haiku-tier agents (simple tasks)
- Works with `aiwg use` command for all providers

**Filter-Based Deployment**:

- **`--filter <pattern>`** - Deploy only agents matching glob pattern (e.g., `*architect*`)
- **`--filter-role <role>`** - Deploy only agents of specified role: `reasoning`, `coding`, `efficiency`
- Enables surgical updates to specific agent subsets

**Model Persistence**:

- **`--save`** - Save model configuration to project `models.json`
- **`--save-user`** - Save to user-level `~/.config/aiwg/models.json`
- Configurations apply to future deployments automatically

**Documentation Updates**:

- `docs/CLI_USAGE.md` - Full model selection, filter, and save flag documentation
- `docs/configuration/model-configuration.md` - Updated with filter and persistence examples
- `README.md` - Added collapsible model selection section

### Fixed

- **Dry-run flag in ensureDir** - Directory creation now respects `--dry-run` across all providers
- **Skill deployment test** - Fixed test to use Claude provider (Factory doesn't support skills)
- **Search auto-navigation** - Fixed search jumping to first result instead of showing clickable results list
- **Deep linking** - Fixed hash-based navigation requiring missing DOM element

### Changed

- Updated `/aiwg-refresh` command to support model selection and filter flags
- Command syntax standardized to use `aiwg use` instead of legacy `-deploy-agents`

---

## [2024.12.4] - 2025-12-12 – "Universal Providers" Release

| What changed              | Why you care                                                  |
| ------------------------- | ------------------------------------------------------------- |
| 5 new providers           | Deploy to Claude, Factory, OpenAI, Cursor, Copilot, OpenCode  |
| `/aiwg-refresh` command   | Update frameworks in-session without leaving Claude Code      |
| Testing-quality addon     | TDD enforcement, mutation testing, flaky detection (6 skills) |
| Live provider tests       | All providers validated with real CLI integration tests       |
| Testing requirements docs | Clear guidance on when full regression testing is required    |

### Added

**Multi-Provider Support** (PRs #62, #63, #64, #65):

- **OpenAI Codex CLI** - Full integration with `.codex/agents/` deployment
- **Cursor IDE** - Native `.cursor/rules/*.mdc` format with AGENTS.md
- **OpenCode** - `.opencode/agent/` structure with AGENTS.md
- **GitHub Copilot** - `.github/agents/*.yaml` with `copilot-instructions.md`
- All providers now deploy agents, commands, and skills consistently
- Platform documentation for each provider in `docs/integrations/`

**In-Session Update Command** (PR #69):

- **`/aiwg-refresh`** - Update AIWG CLI and redeploy frameworks without leaving session
  - `--update-cli` - Update the AIWG CLI itself
  - `--all` / `--sdlc` / `--marketing` / `--utils` - Redeploy specific frameworks
  - `--provider` - Target specific provider
  - `--dry-run` - Preview changes without applying

**Testing-Quality Addon** (PR #68):

- 6 new skills for test enforcement:
  - `tdd-enforce` - Pre-commit hooks + CI coverage gates
  - `mutation-test` - Validate tests beyond coverage (Stryker/PITest)
  - `flaky-detect` - Identify unreliable tests from CI history
  - `flaky-fix` - Pattern-based auto-repair
  - `generate-factory` - Auto-generate test data factories
  - `test-sync` - Detect orphaned tests, missing tests
- Research foundation: Kent Beck (TDD), Google Testing Blog, FlaKat, UTRefactor
- `/setup-tdd` command for project TDD configuration

**Testing Infrastructure** (PRs #66, #67):

- Live CLI integration tests for all providers (Claude, Factory, OpenAI, Cursor, Copilot)
- Factory AI deployment integration tests with real droid validation
- Provider validation matrix in CI

**Documentation**:

- `docs/contributing/testing-requirements.md` - When full regression testing is required
- `docs/development/file-placement-guide.md` - Where to put different file types
- External research references to testing framework
- GitHub Copilot quickstart guide

### Fixed

- **Factory agent mapping** - Correct agent names and tool assignments for Factory droids
- **Codex integration tests** - Resolved test failures in OpenAI provider

### Changed

- Removed `aiwg demo` command in favor of comprehensive documentation
- Testing now enforced as first-class requirement across SDLC framework

---

## [2024.12.3] - 2025-12-11 – "It Just Works" Release

| What changed                     | Why you care                               |
| -------------------------------- | ------------------------------------------ |
| `aiwg doctor` command            | Diagnose installation issues instantly     |
| npm discoverability + badges     | Actually shows up when you search npm      |
| MCP server works from any folder | No more ".aiwg not found" errors           |
| PATH warning on install          | Know immediately if setup needs fixing     |
| Windows + cross-platform fixes   | Works on Windows out of the box            |
| Team directives preserved        | No more lost custom rules on regenerate    |
| GitHub Pages docs                | Temporary landing page while aiwg.io loads |
| @-mention traceability wiring    | Agents navigate codebase via logical paths |
| Workspace cleanup commands       | Prune stale files, archive completed plans |

### Added

- **`aiwg doctor`** - Health check command that diagnoses installation issues and provides fix suggestions
- **Postinstall PATH check** - Friendly warning with shell-specific fix instructions if `aiwg` isn't in PATH
- **GitHub Pages** - Temporary documentation at https://jmagly.github.io/ai-writing-guide
- **@-mention traceability** - Wired cross-references in 14 key files (source→test→requirements→architecture)
- **`/workspace-prune-working`** - Clean up `.aiwg/working/` by promoting, archiving, or deleting stale files
- **`/workspace-realign`** - Sync documentation with codebase changes, archive completed plans

### Changed

- **npm keywords** - Added 14 discoverable keywords (aiwg, agentic-ai, mcp-server, claude-skills, etc.)
- **npm description** - Clear, searchable description
- **README hero section** - Install command front and center
- **MCP server** - Auto-finds project root from any subdirectory (walks up looking for `.aiwg/`)

### Fixed

- **Windows paths** - Replaced string concatenation with `path.join()` throughout
- **CI matrix** - Added Windows runner to GitHub Actions
- **Team directives** - `/aiwg-regenerate-claude` preserves content below `<!-- TEAM DIRECTIVES -->`

---

## [2024.12.2] - 2025-12-10

### Skill Seekers Integration & Usability Improvements

This release adds **Skill Seekers community integration** with two new addons, **workspace health guidance** for transition points, and **standardized command usability** across all flow commands.

#### Added

**Skill Seekers Integration** (PRs #206, #207, #208 to Skill Seekers repo):

- **doc-intelligence addon** (`agentic/code/addons/doc-intelligence/`):
  - Intelligent documentation analysis and generation
  - Cross-repository knowledge synthesis
  - Documentation gap detection and remediation
  - Integrates with Skill Seekers community marketplace
- **skill-factory addon** (`agentic/code/addons/skill-factory/`):
  - Automated skill generation from natural language descriptions
  - Skill template scaffolding and validation
  - Multi-platform skill deployment (Claude, Factory, OpenAI)
- **SDLC Extensions for Skill Seekers**:
  - `skill-seekers-integration` extension with 5 specialized agents
  - Community skill discovery and curation workflows
  - Attribution and licensing compliance automation
- Attribution added to README.md and addon.json files

**Workspace Health Skill** (`aiwg-utils/skills/workspace-health/`):

- Natural language triggers: "check workspace health", "workspace status", "is my workspace aligned"
- Assesses `.aiwg/working/` directory health (stale files, large artifacts)
- Validates documentation alignment with codebase
- Checks artifact freshness and completeness
- Provides actionable recommendations without auto-executing
- Designed for use at phase transitions and after intensive processes

**Post-Completion Guidance**:

- Added "Post-Completion" section to 9 major flow commands:
  - `flow-concept-to-inception`
  - `flow-inception-to-elaboration`
  - `flow-elaboration-to-construction`
  - `flow-construction-to-transition`
  - `flow-delivery-track`
  - `flow-iteration-dual-track`
  - `flow-gate-check`
  - `flow-deploy-to-production`
  - `flow-hypercare-monitoring`
- Recommends workspace health check after workflow completion
- Suggests follow-up actions based on workflow context
- Template: `templates/flow-patterns/post-completion-template.md`

#### Changed

**Command Usability Standardization**:

- Added `--interactive` and `--guidance` parameters to 28 commands:
  - All intake commands (intake-wizard, intake-start, intake-from-codebase, etc.)
  - All flow commands (phase transitions, reviews, deployments)
  - Marketing commands (campaign-kickoff, creative-brief, etc.)
  - Gate and validation commands
- Consistent parameter documentation in frontmatter `argument-hint`
- Added "Optional Parameters" section to command bodies

**Multi-Provider Skill Deployment**:

- Skills now deploy successfully to Factory AI (previously Claude-only)
- Updated smoke tests to verify Factory skill deployment
- `--deploy-skills` works with `--provider factory`

#### Fixed

**Test Suite**:

- Fixed `cli-install.test.ts` smoke test for multi-provider skill deployment
- Test now verifies successful Factory deployment instead of expecting warning

---

## [2024.12.1] - 2025-12-10

### Production-Grade Reliability & Extensibility Release

This is a major release introducing **production-grade reliability patterns** based on academic research, the **AIWG Development Kit** for framework extensibility, **MCP Server** for Model Context Protocol integration, and **CLAUDE.md modernization** with path-scoped rules. Context loading is reduced by 87% for base sessions.

#### Added

**Research Integration** (REF-001, REF-002, REF-003):

- **REF-001**: Bandara et al. (2025) "Production-Grade Agentic AI Workflows" - 9 best practices:
  - BP-1: Direct tool calls over MCP for determinism
  - BP-3: One agent, one responsibility principle
  - BP-4: Single-responsibility agents
  - BP-5: Externalized prompts in version control
  - BP-6: Multi-model consortium for high-stakes outputs
- **REF-002**: Roig (2025) "How Do LLMs Fail In Agentic Scenarios?" - 4 failure archetypes:
  - Archetype 1: Premature Action Without Grounding
  - Archetype 2: Over-Helpfulness Under Uncertainty
  - Archetype 3: Distractor-Induced Context Pollution
  - Archetype 4: Fragile Execution Under Load
  - Key finding: Recovery capability > model size for success
- **REF-003**: MCP 2025-11-25 specification research and integration patterns
- Research references in `docs/references/` for traceable guidance

**AIWG Development Kit** (PR #57, #58):

- Three-tier plugin taxonomy: Frameworks (50+ agents) → Extensions (5-20 agents) → Addons (1-10 agents)
- CLI scaffolding commands:
  - `aiwg scaffold-addon <name>` - Create new addon package
  - `aiwg scaffold-extension <name> --for <framework>` - Create framework extension
  - `aiwg scaffold-framework <name>` - Create complete framework
  - `aiwg add-agent|add-command|add-skill|add-template` - Add components to packages
  - `aiwg validate <path> [--fix]` - Validate package structure
- In-session commands with AI guidance:
  - `/devkit-create-addon`, `/devkit-create-extension`, `/devkit-create-framework`
  - `/devkit-create-agent`, `/devkit-create-command`, `/devkit-create-skill`
  - `/devkit-validate`, `/devkit-test`
- Agent templates: simple (sonnet), complex (sonnet+search), orchestrator (opus+Task)
- Command templates: utility, transformation, orchestration
- Comprehensive documentation: `docs/development/devkit-overview.md`

**Production-Grade Reliability Patterns**:

- **Reliability prompts** in `aiwg-utils/prompts/reliability/`:
  - `decomposition.md` - Task breakdown using 7±2 cognitive rule
  - `parallel-hints.md` - Concurrent execution patterns
  - `resilience.md` - PAUSE→DIAGNOSE→ADAPT→RETRY→ESCALATE protocol
- **Core prompts** in `aiwg-utils/prompts/core/`:
  - `orchestrator.md` - Workflow orchestration guidance
  - `multi-agent-pattern.md` - Primary→Reviewers→Synthesizer pattern
  - `consortium-pattern.md` - Multi-model validation for uncertain outputs
- **New agents**:
  - `consortium-coordinator` - Coordinates multi-agent consensus decisions
  - `self-debug` - Diagnoses and recovers from agent failures
  - `aiwg-developer` - AIWG development assistance with taxonomy knowledge
  - `context-curator` - Pre-filters context, removes distractors (Archetype 3)

**New Addons**:

- **aiwg-hooks** - Claude Code hook templates for workflow tracing:
  - `aiwg-trace.js` - Captures SubagentStart/SubagentStop events
  - JSONL trace format for debugging, performance analysis, audit
  - `trace-viewer.mjs` - View traces as tree/timeline/JSON
- **aiwg-evals** - Automated agent quality assessment:
  - Archetype tests: grounding-test, substitution-test, distractor-test, recovery-test
  - Performance tests: parallel-test, latency-test, token-test
  - Quality tests: output-format, tool-usage, scope-adherence
  - CI integration workflow template
  - Quality reports with trend tracking
- **context-curator** - Distractor filtering for Archetype 3 prevention:
  - Context classification: RELEVANT/PERIPHERAL/DISTRACTOR
  - Scope enforcement rules
  - `.claude/rules/` deployment for runtime guidance

**@-Mention Conventions & Wiring**:

- 5 new commands for artifact traceability:
  - `/mention-wire` - Analyze codebase and inject @-mentions
  - `/mention-validate` - Validate all @-mentions resolve to existing files
  - `/mention-report` - Generate traceability report from @-mentions
  - `/mention-lint` - Lint @-mentions for style consistency
  - `/mention-conventions` - Display naming conventions and placement rules
- Standardized mention patterns in `registry.json`:
  - Requirements: `@.aiwg/requirements/UC-{NNN}-{slug}.md`
  - Architecture: `@.aiwg/architecture/adrs/ADR-{NNN}-{slug}.md`
  - Security: `@.aiwg/security/TM-{NNN}.md`
  - Testing: `@.aiwg/testing/test-cases/TC-{NNN}.md`
- Guidelines: `docs/guides/mention-conventions.md`

**Workspace Maintenance Commands** in aiwg-utils:

- `/workspace-realign` - Sync `.aiwg/` docs with code changes:
  - Analyzes git history since last alignment
  - Archives stale documents, flags missing docs
- `/workspace-prune-working` - Clean `.aiwg/working/` directory:
  - Promotes finalized docs to permanent locations
  - Archives useful historical content
  - Deletes truly temporary files
- `/workspace-reset` - Complete `.aiwg/` wipe with safety features:
  - Backup creation, selective preservation (intake, team)
  - Requires confirmation (`RESET`) or `--force`

**Framework-Scoped Workspace Structure** (PR #54):

- Multi-framework coexistence in same project:
  - Marketing can read SDLC artifacts (feature specs) for launch content
  - Each framework maintains isolated write scope
- Target structure:
  ```
  .aiwg/
  ├── frameworks/
  │   ├── sdlc-complete/     # SDLC artifacts
  │   └── media-marketing-kit/  # Marketing artifacts
  └── shared/                 # Cross-framework resources
  ```
- Rollback CLI improvements for finding backups
- Assessment reports and working artifacts

**Skills System Expansion**:

- 6 new skills in aiwg-utils:
  - `claims-validator` - Validates factual claims in content
  - `config-validator` - Validates AIWG configuration files
  - `nl-router` - Natural language command routing
  - `parallel-dispatch` - Parallel agent coordination
  - `project-awareness` - Project context detection
  - `template-engine` - Template rendering and variable substitution
  - `artifact-metadata` - Artifact metadata extraction

**npm Package Distribution** (PR #55):

- Published to npm as `aiwg` package
- Global installation: `npm install -g aiwg`
- Package includes: bin/, src/, tools/, agentic/, docs/, core/
- Semantic versioning: 2024.12.1
- Automated publish workflow via GitHub Actions

**MCP Server Implementation** (Phase 1):

- Complete MCP server following 2025-11-25 specification (`src/mcp/server.mjs`)
- 5 MCP tools:
  - `workflow-run` - Execute AIWG workflows with automatic prompt integration
  - `artifact-read` - Read artifacts from `.aiwg/` directory
  - `artifact-write` - Write artifacts to `.aiwg/` directory
  - `template-render` - Render AIWG templates with variable substitution
  - `agent-list` - List available AIWG agents by framework
- 3 MCP resources:
  - `aiwg://prompts/catalog` - Prompts catalog
  - `aiwg://templates/catalog` - Templates catalog
  - `aiwg://agents/catalog` - Agents catalog
  - Dynamic URI templates for specific items
- 3 MCP prompts (automatically integrated into workflow-run):
  - `decompose-task` - Break complex tasks into manageable subtasks
  - `parallel-execution` - Identify parallelizable work
  - `recovery-protocol` - PAUSE→DIAGNOSE→ADAPT→RETRY→ESCALATE error handling
- Workflow metadata with complexity analysis and step descriptions
- MCP CLI commands: `aiwg mcp serve`, `aiwg mcp install`, `aiwg mcp info`
- Comprehensive test suite: 13 tests covering all MCP functionality
- Test fixture project (`test/fixtures/mcp-test-project/`) for validation

**CLAUDE.md Modernization**:

- New modular CLAUDE.md structure (134 lines vs 1,018 - **87% reduction**)
- Path-scoped rules in `.claude/rules/`:
  - `sdlc-orchestration.md` - Loaded when working in `.aiwg/**`
  - `voice-framework.md` - Loaded when working in `**/*.md`
  - `development.md` - Loaded when working in `src/**`, `test/**`
  - `agent-deployment.md` - Loaded when working in `.claude/agents/**`
- Reference documentation in `docs/reference/`:
  - `ORCHESTRATOR_GUIDE.md` - Full orchestration reference (on-demand via @-mentions)
- Context loading follows Anthropic best practices for token efficiency

**Centralized Registry**:

- `agentic/code/config/registry.json` - Single source of truth for:
  - AIWG path resolution (eliminates duplication across 20+ commands)
  - Natural language pattern mappings (70+ phrases → flow commands)
  - Artifact path definitions
  - Provider-specific configurations (Claude, Factory, OpenAI, Warp)
  - @-mention patterns for traceability

**MCP Research & Documentation**:

- `docs/references/REF-003-mcp-specification-2025.md` - MCP 2025-11-25 research
- Updated platform adapter specification with MCP-first architecture

#### Changed

**Agent Design Philosophy** (from research):

- Agents now follow "10 Golden Rules" from Agent Design Bible:
  - Rule 1: Ground before acting (Archetype 1 prevention)
  - Rule 2: Escalate uncertainty (Archetype 2 prevention)
  - Rule 3: Scope context (Archetype 3 prevention)
  - Rule 4: Decompose tasks (Archetype 4 prevention)
  - Rule 5-10: Single responsibility, external prompts, tool discipline, etc.
- Agent linter validates rules compliance

**Command Updates**:

- `/aiwg-regenerate-claude` now generates modular structure by default
  - `--legacy` flag available for old monolithic format
  - Reports context reduction metrics in output
  - Generates `.claude/rules/` files based on detected frameworks

**Context Loading Strategy**:

- Base context: 134 lines (always loaded)
- SDLC context: +180 lines (loaded only when working in `.aiwg/`)
- Voice context: +75 lines (loaded only when working in `**/*.md`)
- Dev context: +85 lines (loaded only when working in `src/`, `test/`)
- Detailed docs: On-demand via `@docs/reference/` mentions

**Addon Structure Migration** (PR #50):

- Writing Quality migrated to addon structure (`agentic/code/addons/writing-quality/`)
- Clear addon taxonomy established (Frameworks, Addons, Extensions)
- Plugin management CLI commands added

**Dependencies**:

- Added `@modelcontextprotocol/sdk` ^1.24.0 (MCP server)
- Added `zod` ^3.25.0 (schema validation)

#### Fixed

**MCP Server**:

- Prompt argsSchema type handling (MCP passes all args as strings)
- `mcp install --dry-run` flag parsing

**Documentation**:

- Updated CLAUDE.md to follow 100-200 line best practice
- Removed redundant orchestration guidance from multiple locations
- Consolidated natural language translations into registry
- Removed inflated metrics and unimplemented feature claims from README
- Removed internal project status and roadmap from public README

**CLI Tooling**:

- `aiwg -update` now refreshes shell aliases properly
- Rollback CLI finds backups in both workspace and project locations
- Fixed skills not deploying for voice-framework, SDLC, and MMK frameworks
- Fixed metadata-validation workflow to skip gitignored directories

**Tests**:

- Comprehensive test remediation for SDLC framework and writing modules
- TypeScript unused variable errors resolved across codebase
- Added CLI installation smoke tests

### Migration Guide

**For Existing Projects (CLAUDE.md Modernization):**

The new modular CLAUDE.md structure is opt-in. Existing monolithic CLAUDE.md files continue to work. To migrate:

1. Backup your current CLAUDE.md (preserved automatically by regenerate command)
2. Run `/aiwg-regenerate-claude` to generate modular structure
3. Review generated `.claude/rules/` files
4. Add team-specific content below `<!-- TEAM DIRECTIVES -->` marker

**For Production-Grade Patterns:**

1. Update AIWG installation:

   ```bash
   aiwg -update  # Or: aiwg -reinstall for clean install
   ```

2. Deploy new addons:

   ```bash
   aiwg use all  # Deploys all frameworks + new addons
   ```

3. Import reliability prompts in your CLAUDE.md:
   ```markdown
   See @~/.local/share/ai-writing-guide/agentic/code/addons/aiwg-utils/prompts/reliability/resilience.md
   ```

**For Development Kit:**

Use scaffolding commands to create new packages:

```bash
aiwg scaffold-addon my-utils --description "My custom utilities"
aiwg add-agent code-helper --to my-utils --template simple
```

Or in-session with AI guidance:

```bash
/devkit-create-addon my-utils --interactive
```

**For MCP Integration:**

```bash
# Start MCP server
aiwg mcp serve

# Or install config for your client
aiwg mcp install claude  # For Claude Desktop
aiwg mcp install cursor  # For Cursor IDE

# View MCP info
aiwg mcp info
```

**For @-Mention Traceability:**

1. Wire mentions into existing artifacts:

   ```bash
   /mention-wire --target .aiwg/requirements/
   ```

2. Validate all mentions resolve:
   ```bash
   /mention-validate
   ```

---

## [0.9.1] - 2025-12-08

### Voice Framework & Skills System Release

This release introduces the **Voice Framework** addon and comprehensive **Skills system** across all frameworks. The CLI tooling has been updated to deploy skills automatically with framework installations.

#### Added

**Voice Framework Addon** (PR #52):

- 4 built-in voice profiles for consistent, authentic writing:
  - `technical-authority` - Direct, precise, confident (API docs, architecture)
  - `friendly-explainer` - Approachable, encouraging (tutorials, onboarding)
  - `executive-brief` - Concise, outcome-focused (business cases, reports)
  - `casual-conversational` - Relaxed, personal (blogs, newsletters)
- 4 voice skills:
  - `voice-apply` - Transform content to match a specified voice profile
  - `voice-create` - Generate new profiles from descriptions or examples
  - `voice-blend` - Combine multiple profiles with weighted ratios
  - `voice-analyze` - Analyze content's current voice characteristics
- YAML voice profile schema with tone, vocabulary, structure, perspective settings
- Project-specific voice profiles via `.aiwg/voices/`

**Skills System** (PR #51):

- Claude Code Skills support across all frameworks (SKILL.md format)
- 29 total skills deployed with `aiwg use all`:
  - 1 writing-quality skill (ai-pattern-detection)
  - 6 aiwg-utils skills (config-validator, project-awareness, etc.)
  - 4 voice-framework skills (voice-apply, voice-create, voice-blend, voice-analyze)
  - 10 SDLC framework skills (project-health, artifact-indexer, etc.)
  - 8 MMK framework skills (campaign-tracker, content-scheduler, etc.)
- Skills auto-deploy with `aiwg use <framework>`

**CLI Improvements**:

- New `aiwg use writing` command for Writing Quality + Voice Framework
- `--deploy-skills` flag for explicit skill deployment
- Skills deployment by mode: general, writing, sdlc, marketing, both, all
- Dry-run support for skill deployment testing

**Test Coverage**:

- `test/unit/cli/skill-deployer.test.ts` - 20 tests for skill deployment
- `test/unit/writing/voice-profile.test.ts` - 16 tests for voice profiles
- Integration tests for deploy-agents.mjs skill deployment

#### Changed

**Documentation Updates**:

- Updated all quickstart guides with Voice Framework sections
- Added voice profile usage to CLI_USAGE.md
- Updated integration quickstarts (Claude Code, Warp Terminal)
- Added Voice Framework integration to writing-quality addon README

**Deprecations**:

- `validation/banned-patterns.md` deprecated in favor of voice profiles
- Pattern-avoidance approach replaced by positive voice definition

#### Fixed

**CLI Tooling**:

- Fixed skills not deploying for voice-framework, SDLC, and MMK frameworks
- Fixed mode filtering for skill deployment
- Added provider restriction messaging (skills Claude-only currently)

### Migration Guide

**From banned-patterns to Voice Framework:**

1. Deploy the writing framework:

   ```bash
   aiwg use writing
   ```

2. Replace pattern avoidance with voice profiles:

   ```text
   # Before (pattern avoidance)
   "Write this avoiding AI patterns like 'delve into', 'it's important to note'"

   # After (voice definition)
   "Write this in technical-authority voice"
   ```

3. Create custom voice profiles for your project:
   ```yaml
   # .aiwg/voices/my-brand.yaml
   name: my-brand
   description: Our brand voice
   tone:
     formality: 0.5
     confidence: 0.8
   ```

---
