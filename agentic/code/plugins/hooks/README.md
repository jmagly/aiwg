# AIWG Hooks

Claude Code hooks for workflow tracing and observability.

## Features

- **Workflow Tracing**: Capture multi-agent workflow traces
- **JSONL Output**: Streaming data for analysis
- **Session Management**: Track session state across interactions
- **Timeline Visualization**: Understand workflow execution

## Hooks

- `SessionStart`: Initialize tracing on session start
- `SubagentStart`: Record agent ID and type
- `SubagentStop`: Capture agent transcript path

## Quick Start

The aiwg-permissions hook is retired. For fewer prompts, use Claude Code's own narrow permission rules.
Verbose tool tracing logs raw tool input; stop tracing copies subagent transcripts.

Deploy the addon with `aiwg use aiwg-hooks --provider claude` to manage hook registration.

Traces are written to `.aiwg/traces/` in JSONL format.

## Documentation

- Full guide: https://docs.aiwg.io/hooks
- Discord: https://discord.gg/BuAusFMxdA
