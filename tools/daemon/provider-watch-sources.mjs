// Defines the built-in provider watch targets and source metadata.

/**
 * Source definition for a single provider watch target.
 * @typedef {Object} WatchSource
 * @property {string} type - Source type: 'npm' | 'github-release' | 'changelog-url' | 'docs-url'
 * @property {string} url - URL or package name to monitor
 * @property {string} [path] - Subpath for docs or changelog scraping
 */

/**
 * Provider definition with all watch sources.
 * @typedef {Object} ProviderDef
 * @property {string} id - Provider identifier (matches capability-matrix.yaml)
 * @property {string} displayName - Human-readable name
 * @property {WatchSource[]} sources - Ordered list of watch sources
 * @property {string[]} referenceFiles - Local files to update when changes detected
 * @property {string[]} integrationDocs - Integration docs that may need updating
 */

/** Built-in provider source definitions */
export const PROVIDER_SOURCES = [
  {
    id: 'claude-code',
    displayName: 'Claude Code',
    sources: [
      { type: 'npm', url: '@anthropic-ai/claude-code' },
      { type: 'github-release', url: 'anthropics/claude-code' },
      { type: 'docs-url', url: 'https://docs.anthropic.com/en/docs/claude-code' },
    ],
    referenceFiles: ['.aiwg/references/platforms/claude-code.md'],
    integrationDocs: [],
  },
  {
    id: 'cursor',
    displayName: 'Cursor',
    sources: [
      { type: 'changelog-url', url: 'https://www.cursor.com/changelog' },
      { type: 'docs-url', url: 'https://docs.cursor.com' },
    ],
    referenceFiles: ['.aiwg/references/platforms/cursor.md'],
    integrationDocs: ['docs/integrations/cursor-quickstart.md'],
  },
  {
    id: 'copilot',
    displayName: 'GitHub Copilot',
    sources: [
      { type: 'github-release', url: 'github/copilot-docs' },
      { type: 'docs-url', url: 'https://docs.github.com/en/copilot' },
    ],
    referenceFiles: ['.aiwg/references/platforms/github-copilot.md'],
    integrationDocs: [],
  },
  {
    id: 'factory',
    displayName: 'Factory AI',
    sources: [
      { type: 'docs-url', url: 'https://docs.factory.ai' },
    ],
    referenceFiles: ['.aiwg/references/platforms/factory-ai.md'],
    integrationDocs: [],
  },
  {
    id: 'devin',
    displayName: 'Devin Desktop',
    sources: [
      { type: 'changelog-url', url: 'https://windsurf.com/changelog' },
      { type: 'docs-url', url: 'https://docs.windsurf.com' },
    ],
    referenceFiles: ['.aiwg/references/platforms/windsurf.md'],
    integrationDocs: [],
  },
  {
    id: 'warp',
    displayName: 'Warp',
    sources: [
      { type: 'docs-url', url: 'https://docs.warp.dev' },
    ],
    referenceFiles: ['.aiwg/references/platforms/warp.md'],
    integrationDocs: [],
  },
  {
    id: 'codex',
    displayName: 'OpenAI Codex CLI',
    sources: [
      { type: 'npm', url: '@openai/codex' },
      { type: 'github-release', url: 'openai/codex' },
    ],
    referenceFiles: [],
    integrationDocs: [],
  },
  {
    id: 'opencode',
    displayName: 'OpenCode',
    sources: [
      { type: 'npm', url: 'opencode' },
      { type: 'github-release', url: 'opencode-ai/opencode' },
    ],
    referenceFiles: ['.aiwg/references/platforms/opencode.md'],
    integrationDocs: [],
  },
  {
    id: 'openclaw',
    displayName: 'OpenClaw',
    sources: [
      { type: 'docs-url', url: 'https://docs.openclaw.ai' },
    ],
    referenceFiles: ['.aiwg/references/platforms/openclaw.md'],
    integrationDocs: [],
  },
];

