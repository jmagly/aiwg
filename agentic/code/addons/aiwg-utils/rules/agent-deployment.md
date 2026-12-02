---
enforcement: high
activation: paths
summary: Use tier aliases with model-role/model-tier metadata in source definitions; compile provider model IDs during deployment and follow tool and isolation conventions.
bound_to:
  skills:
    - use
    - aiwg-refresh
    - aiwg-regenerate
    - add-agent
    - devkit-create-agent
    - deploy-gen
  agents:
    - aiwg-steward
    - aiwg-developer
paths:
  - .claude/agents/**
  - .factory/droids/**
  - .codex/agents/**
  - .opencode/agent/**
  - agentic/**
  - AGENTS.md
  - tools/agents/providers/**
---

# Agent Deployment Rules

**Enforcement Level**: HIGH
These rules apply when working with agent definitions and multi-provider deployment.

## Agent Ecosystem

### Categories

**General-Purpose Writing Agents** (`agentic/code/agents/`):
- `writing-validator` - Validates voice consistency and authenticity
- `prompt-optimizer` - Enhances prompts using AIWG principles
- `content-diversifier` - Generates varied examples and perspectives

**SDLC Framework Agents** (`agentic/code/frameworks/sdlc-complete/agents/`):
- 64 specialized agents covering all SDLC phases
- See `@$AIWG_ROOT/agentic/code/frameworks/sdlc-complete/agents/manifest.json` for complete list

**Marketing Agents** (`agentic/code/frameworks/media-marketing-kit/agents/`):
- 37 marketing-focused agents covering campaign lifecycle
- See `@$AIWG_ROOT/agentic/code/frameworks/media-marketing-kit/agents/manifest.json` for complete list

## Multi-Provider Support

### Deployment Commands

```bash
# Claude Code (default - creates .claude/agents/)
aiwg -deploy-agents --mode sdlc

# GitHub Copilot (creates .github/agents/*.yaml + copilot-instructions.md)
aiwg -deploy-agents --provider copilot --mode sdlc

# Factory AI (creates .factory/droids/ + AGENTS.md)
aiwg -deploy-agents --provider factory --mode sdlc --deploy-commands --create-agents-md

# OpenCode (creates .opencode/agent/ + AGENTS.md)
aiwg -deploy-agents --provider opencode --mode sdlc --deploy-commands --create-agents-md

# Cursor (creates .cursor/rules/ + AGENTS.md)
aiwg -deploy-agents --provider cursor --mode sdlc --deploy-commands --create-agents-md

# OpenAI/Codex (creates .codex/agents/)
aiwg -deploy-agents --provider openai

# As single AGENTS.md file
aiwg -deploy-agents --provider openai --as-agents-md
```

### Model Override

Default models defined in `agentic/code/frameworks/sdlc-complete/config/models.json`.

```bash
aiwg -deploy-agents --provider factory \
  --reasoning-model <your-reasoning-model> \
  --coding-model <your-coding-model> \
  --efficiency-model <your-efficiency-model>
```

### Provider-Specific Guidance

- **Factory AI**: See `agentic/code/frameworks/sdlc-complete/agents/factory-compat.md`
- **OpenCode**: See `docs/integrations/opencode-quickstart.md`
- **Cursor**: See `docs/integrations/cursor-quickstart.md`
- **OpenAI/Codex**: See `agentic/code/frameworks/sdlc-complete/agents/openai-compat.md`

## Agent Definition Format

### Metadata Structure

```yaml
---
name: agent-name
description: Brief agent description
model: sonnet
model-role: coding
model-tier: standard
tools: Read, Write, MultiEdit, Bash, WebFetch, Glob, Grep
orchestration: false
category: sdlc-setup
---

# Agent Name

[Agent instructions and capabilities]
```

### Source Model Policy and Deployment Compilation (CRITICAL)

Canonical agent definitions must use a tier alias (`haiku`, `sonnet`, or `opus`) plus provider-neutral `model-role` and `model-tier` metadata. Do not put vendor model IDs or provider-qualified IDs in governed source `model` fields. The enforced source policy is `test/unit/models/corpus-policy.test.ts`; keep examples compliant with that test.

Roles are `efficiency`, `coding`, or `reasoning`; tiers are `economy`, `standard`, or `premium`. Choose the cheapest capable tier. Typical combinations are:

| Source alias | Role | Tier | Use |
|---|---|---|---|
| `model: haiku` | `model-role: efficiency` | `model-tier: economy` | Bounded, routine work |
| `model: sonnet` | `model-role: coding` | `model-tier: standard` | Implementation work |
| `model: opus` | `model-role: reasoning` | `model-tier: premium` | Reviewed complex reasoning |

Role and tier are separate intent: coding or reasoning work can also use economy when sufficient. Premium defaults require an approved entry in `agentic/code/providers/premium-model-allowlist.v1.json` and matching `model-rationale`; follow the escalation-discipline rule before escalation. Governed skills declare the same intent under `commandHint` using `model`, `modelRole`, and `modelTier` (and `modelRationale` for premium).

Provider model IDs belong in model configuration and generated deployment output. The Claude deployer (`tools/agents/providers/claude.mjs`) compiles bare source aliases to configured `claude` reasoning/coding/efficiency model IDs from the merged `models.json` configuration. Canonical model-worker wrappers use the provider catalog and wrapper resolver. Other providers translate intent to their supported native controls; skill model controls depend on provider capability.

The 1M-context concern in #1442 applies at dispatch: an unresolved Claude alias can inherit a parent's context attributes and hit the usage-credit gate. Use the deployer to produce configured model IDs rather than changing source definitions to vendor IDs. Context opt-ins and explicit operator overrides belong in provider/model configuration; do not assume a fixed context window from a source alias.

`aiwg doctor` reports aliases that still need compilation in deployed agents, not an error for canonical source aliases. Redeploy with `aiwg use <framework> --provider claude --copy` and inspect the generated model selector. Doctor also reports each provider's agent/skill model-control capability; it does not promise pinned skill models on unsupported surfaces.

### Tool Selection Guidelines

| Task Type | Recommended Tools |
|-----------|------------------|
| Code analysis | Read, Glob, Grep |
| Code modification | Read, Write, MultiEdit |
| Build/test execution | Bash |
| Research | WebFetch, WebSearch |
| File discovery | Glob, Grep |

## Working with Agents

### Parallel Execution Pattern

Launch multiple agents in a single message:

```
Task(security-architect) -> Security validation
Task(test-architect) -> Testability review
Task(requirements-analyst) -> Requirements traceability
Task(technical-writer) -> Clarity and consistency
```

### Agent Isolation

All agents work independently with isolated contexts regardless of platform. Each agent:
- Has its own context window
- Cannot directly communicate with other agents
- Returns results to the orchestrator for synthesis
