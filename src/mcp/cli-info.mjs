// Capability help for the registered MCP surface.
/**
 * Show server capabilities
 */
export async function showInfo() {
  console.log(`
AIWG MCP Server v1.0.0
Protocol Version: 2025-11-25

POSITIONING:
  MCP is optional and provider-agnostic. Baseline AIWG reachability is file
  deployment plus CLI discovery: aiwg discover / aiwg show <type> <name>.

CORE TOOLS (20, always registered):
  discover                         Cross-type ranked catalog search
  skill-list / skill-show           Skill catalog and SKILL.md body fetch
  command-list / command-show       CLI command catalog and command spec fetch
  rule-inventory                    Scoped rule activation and binding inventory
  rule-list / rule-show             Rule catalog and rule body fetch
  agent-list / agent-show           Agent catalog and agent definition fetch
  template-list / template-show      Template catalog and raw template fetch
  template-render                   Render AIWG template with variables
  command-run                       Allow-listed CLI dispatch; confirmation-gated when needed
  artifact-read / artifact-write    Project .aiwg/ artifact IO
  ask-user                         Structured user question via elicitation or Markdown
  aiwg_authorization_grant_lookup   Read-only list/search/explain of signed grants
  aiwg_authorization_grant_request  Save a bounded grant only after native form confirmation
  aiwg_role_grant_request           Approve exact role YAML and agent assignment via native confirmation

OPT-IN TOOLSETS (72 additional tools, including explicit workers):
  flows          flow-list / flow-show / flow-run
  missions       mission-guide / mission-dispatch / mission-status / worker-resolve
  memory         memory-* and reflections-* storage operations
  kb             kb-* storage operations
  research       provenance-* and research-store-* storage operations
  activity-log   show / append / stats
  index          build / query / deps / stats
  ralph          start / status / abort / attach
  mc             start / dispatch / status / stop / list
  ops            status / list / use / push
  sandbox        fleet inventory / mutation / reconciliation and governed activity
  decision       validation / evaluation / rules / features / calibration
  workers        worker-invoke, worker-verify-deliver (explicit opt-in; all excludes workers)

Enable opt-in tools:
  AIWG_MCP_TOOLSETS=flows,missions,memory,kb,ralph,sandbox aiwg mcp serve
  aiwg mcp serve --toolsets all
  aiwg mcp serve --toolsets all,workers  # explicitly enable worker-invoke

RESOURCES:
  aiwg://prompts/catalog              List of prompt templates
  aiwg://templates/catalog            List of document templates
  aiwg://agents/catalog               List of available agents
  aiwg://prompts/{category}/{name}    Specific prompt template
  aiwg://templates/{fw}/{cat}/{name}  Specific document template
  aiwg://agents/{framework}/{name}    Specific agent definition

PROMPTS:
  decompose-task       Break complex task into subtasks
  parallel-execution   Identify parallelizable work
  recovery-protocol    PAUSE->DIAGNOSE->ADAPT->RETRY->ESCALATE

TRANSPORTS:
  stdio    Standard input/output (default, for local use)
  http     Streamable HTTP (for remote/containerized use)

ENVIRONMENT:
  AIWG_ROOT          Path to AIWG installation (default: ~/.local/share/ai-writing-guide)
  AIWG_MCP_TOOLSETS  Comma-separated opt-in toolsets; all excludes workers
  AIWG_SANDBOX_MANAGEMENT_URL         Sandbox management API origin (HTTPS except loopback)
  AIWG_SANDBOX_MANAGEMENT_TOKEN_FILE  Mode-0600 management bearer file for sandbox tools

Docs:
  docs/integrations/mcp-capability-audit.md
`);
}
