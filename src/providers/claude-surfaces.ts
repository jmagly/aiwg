// Declared interfaces share the Claude adapter; they never create provider ids.
import type { ProviderRelatedSurface } from './provider-definition-schema.js';

const codePaths = {
  rules: ['.claude/rules/'],
  skills: ['.claude/skills/', '.claude/.aiwg/skills/'],
  agentsMd: ['CLAUDE.md'],
  legacy: [],
};

export const CLAUDE_SURFACES: ProviderRelatedSurface[] = [
  {
    id: 'claude-code-cli', displayName: 'Claude Code CLI',
    relationship: 'same-provider', deployable: true, aliases: ['cli'],
    paths: codePaths,
    notes: ['Uses the existing claude deployment adapter and deployment receipt.'],
  },
  {
    id: 'claude-desktop', displayName: 'Claude Desktop Code tab',
    relationship: 'same-provider', deployable: true, aliases: ['desktop', 'cc-desktop'],
    paths: codePaths,
    notes: [
      'Shared Claude Code paths observed on grissom, 2026-09-21; see docs/planning/claude-desktop-provider/assessment-and-issue-plan.md section 2.1.',
      'Desktop-only launch and scheduled-task writers require positive Desktop detection or AIWG_CLAUDE_SURFACE=desktop; remote environments remain unverified.',
    ],
  },
  {
    id: 'claude-desktop-chat', displayName: 'Claude Desktop chat / Cowork',
    relationship: 'companion-standard', deployable: false, aliases: [],
    paths: { rules: [], skills: [], agentsMd: [], legacy: [] },
    notes: ['MCP/MCPB integration only; this surface does not select the Claude Code deployment adapter.'],
  },
  {
    id: 'claude-code-web', displayName: 'Claude Code Web',
    relationship: 'future-provider', deployable: false, aliases: [],
    paths: { rules: [], skills: [], agentsMd: [], legacy: [] },
    notes: ['Deployment and runtime markers are unverified; no provider alias or writer is enabled.'],
  },
];
