import { parseYamlMetadata, splitFrontmatter } from '../utils/frontmatter.mjs';
// Parse the portable skill command frontmatter contract.
export interface SkillFrontmatter {
  description?: string;
  commandHint?: {
    argumentHint?: string;
    allowedTools?: string | string[];
    template?: string;
    model?: string;
    modelRole?: 'reasoning' | 'coding' | 'efficiency';
    modelTier?: 'economy' | 'standard' | 'premium';
    modelEffort?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
    modelRationale?: string;
    category?: string;
    orchestration?: boolean;
    executionSteps?: string[];
    cliDisabled?: boolean;
  };
  userInvocable?: boolean;
  effort?: number;
  context?: string;
  disableModelInvocation?: boolean;
  allowedTools?: string | string[];
}

// ============================================
// Provider Configuration
// ============================================

/**
 * Providers that need command files generated from skills.
 *
 * Providers not listed here get skills deployed natively (no translation needed).
 */
const PROVIDERS_NEEDING_COMMANDS = new Set([
  'factory',
  'opencode',  // OpenCode scans .opencode/command/**/*.md via ConfigCommand.load() (PUW-006 #1107)
  'warp',
  'copilot',
  'codex',
  'openclaw',
]);

/**
 * Providers where skills are deployed natively (no command generation needed).
 */
const SKILLS_ONLY_PROVIDERS = new Set([
  'antigravity',
  'claude',
  'cursor',
  'devin', // Devin 3.x loads .devin/skills/ natively; commands deploy as skills
  'grokbot',
  'hermes',
  'muse', // #236: skills deploy natively; no command translation (indexed-only agents/commands/rules)
  'openhuman',
  'pi',
  'omp',
]);

/**
 * Check if a provider needs command files generated from skills.
 */
export function providerNeedsCommands(provider: string): boolean {
  return PROVIDERS_NEEDING_COMMANDS.has(provider);
}

/**
 * Check if a provider uses skills natively (no command translation).
 */
export function providerUsesSkillsNatively(provider: string): boolean {
  return SKILLS_ONLY_PROVIDERS.has(provider);
}

// ============================================
// Frontmatter Parsing
// ============================================

/** Parse portable skill metadata with YAML scalar and block semantics. */
export function parseFrontmatter(content: string): { frontmatter: SkillFrontmatter; body: string } {
  const { frontmatter: raw, body } = splitFrontmatter(content);
  if (raw === null) return { frontmatter: {}, body };
  const metadata = parseYamlMetadata(raw);
  return {
    frontmatter: {
      ...metadata,
      userInvocable: metadata.userInvocable ?? metadata['user-invocable'],
      disableModelInvocation: metadata.disableModelInvocation ?? metadata['disable-model-invocation'],
      allowedTools: metadata['allowed-tools'],
    },
    body,
  };
}
