# Provider Inventory

AIWG has **19 named provider integrations**. The source-of-truth registry is
`src/providers/provider-definitions.ts`; capability details are maintained in
`agentic/code/providers/capability-matrix.yaml`.

| Provider ID | Display name | Status | Deployment scope |
|---|---|---|---|
| `antigravity` | [Google Antigravity CLI](antigravity.md) | Experimental | Project |
| `claude` | [Claude Code CLI / Desktop Code tab](claude-desktop.md) | Stable | Project |
| `codex` | OpenAI Codex | Stable | Mixed project/user |
| `copilot` | GitHub Copilot | Stable | Project |
| `cursor` | Cursor IDE | Stable | Project |
| `deepseek-harness` | [DeepSeek Harness](deepseek-harness.md) | Experimental | Project |
| `factory` | Factory AI | Stable | Project |
| `flue` | [Flue onboarding and Node example](flue.md) | Experimental | Project; three tools, two specialists, skills, SQLite state |
| `grokbot` | [Grok Bot](../integrations/grokbot-quickstart.md) | Stable | Mixed project/user (skills fail-closed until `AIWG_GROKBOT_SKILLS_DIR`) |
| `grok-build` | [Grok Build CLI](../integrations/grok-build-quickstart.md) | Experimental | Mixed project/user (`$GROK_HOME`; kernel skills + AGENTS.md; [Linux 1.0.77 evidence, Windows/WSL deferred](grok-build-evidence/2026-11-09.md)) |
| `hermes` | Hermes | Stable | Mixed project/user |
| `muse` | Muse Code | Stable | Mixed project/user (`.agents/skills/` project; user root resolves `$XDG_CONFIG_HOME/muse/skills` at deploy time) |
| `opencode` | OpenCode | Stable | Project |
| `openclaw` | OpenClaw | Stable | User |
| `openhuman` | OpenHuman | Experimental | Mixed project/user |
| `pi` | [Pi Coding Agent](https://pi.dev/) | Experimental | Project |
| `omp` | [Oh My Pi](omp.md) | Experimental | Mixed project/user |
| `warp` | Warp Terminal | Stable | Project |
| `devin` | Devin Desktop | Stable compatibility adapter | Project |

Claude Desktop Code tab is a declared surface of `claude`, sharing its adapter
and deployment receipt. Desktop chat/Cowork and Code Web are nondeployable
related surfaces. None adds a named integration; the current test-enforced
count is 19 (the #2628 issue originally said 17). See the
[Desktop surface guide](claude-desktop.md).

`agy` is the only alias for `antigravity` and is also Google's CLI executable.
`dsh` selects `deepseek-harness` and is also its CLI executable. Bare
`deepseek` is deliberately not an AIWG harness-provider alias because it names
the separate LLM/API vendor category.
`oh-my-pi` is an alias for `omp`; OMP is distinct from the original `pi` provider.
The `pi` provider targets Pi Coding Agent, the minimal agent harness published
at [pi.dev](https://pi.dev/); it remains one provider identity.
`devin` is the canonical Devin Desktop id; `windsurf` is a deprecated alias, not an additional provider. Bare `grok` is deliberately not an AIWG provider alias because it names the xAI model/API category; use `grokbot` for Grok Bot and `grok-build` for the xAI Grok Build CLI/TUI. Grok web Build is not the CLI adapter.
`muse` is the only AIWG provider id for Muse Code; no aliases are registered (see `docs/architecture/adr-muse-provider-target.md`).

The `generic`
adapter is a twentieth registry entry used to emit portable files for custom
or unknown harnesses; it is deliberately excluded from the named-integration
count. Product interfaces, model APIs, MCP servers, and aliases are likewise
not counted as separate provider integrations.

Use `aiwg help` for accepted selectors and
`aiwg steward capabilities --provider <id>` for the supported feature surface.
