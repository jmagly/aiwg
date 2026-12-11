import { hooksHandler } from './hooks.js';
/**
 * CLI Handler Index (including Mission Control and access roles)
 *
 * Aggregates all extracted command handlers for registry-based routing.
 *
 * @implements @docs/architecture/cli/adr-001-unified-extension-registry.md
 * @tests @test/unit/cli/handlers/index.test.ts
 * @issue #42
 */

// Re-export types
export * from './types.js';
export { createScriptRunner, DefaultScriptRunner } from './script-runner.js';

// Import all handlers
import { helpHandler } from './help.js';
import { versionHandler } from './version.js';
import { authHandler } from './auth.js';
import { useHandler } from './use.js';
import {
  statusHandler,
  wizardHandler,
  migrateWorkspaceHandler,
  rollbackWorkspaceHandler,
  workspaceHandlers,
} from './workspace.js';
import {
  prefillCardsHandler,
  contributeStartHandler,
  validateMetadataHandler,
  doctorHandler,
  contextFirewallHandler,
  updateHandler,
  utilityHandlers,
} from './utilities.js';
import { skillLintHandler } from './skill-lint.js';
import {
  addAgentHandler,
  addCommandHandler,
  addSkillHandler,
  addBehaviorHandler,
  addTemplateHandler,
  scaffoldAddonHandler,
  scaffoldExtensionHandler,
  scaffoldFrameworkHandler,
  scaffoldingHandlers,
} from './scaffolding.js';
import {
  behaviorHandler,
  daemonHandler,
  daemonInitHandler,
  daemonHandlers,
} from './daemon.js';
import {
  housekeeperHandler,
  housekeeperHandlers,
} from './housekeeper.js';
import {
  ralphHandler,
  ralphStatusHandler,
  ralphAbortHandler,
  ralphResumeHandler,
  ralphAttachHandler,
  ralphExternalHandler,
  ralphMemoryHandler,
  ralphConfigHandler,
  ralphHandlers,
} from './ralph.js';
import {
  mcpHandler,
  catalogHandler,
  listHandler,
  removeHandler,
  promoteHandler,
  newBundleHandler,
  quickrefHandler,
  newProjectHandler,
  installPluginHandler,
  uninstallPluginHandler,
  pluginStatusHandler,
  packagePluginHandler,
  packageAllPluginsHandler,
  indexHandler,
  corpusHandler,
  discoverHandler,
  showHandler,
  featuresHandler,
  skillsHandler,
  configHandler,
  opsHandler,
  storageHandler,
  activityLogHandler,
  kbHandler,
  memoryHandler,
  reflectionsHandler,
  provenanceHandler,
  researchStoreHandler,
  researchQueryHandler,
  chunkHandler,
  fanoutHandler,
  rlmPrepHandler,
  rlmSearchHandler,
  rlmStatusCliHandler,
  rlmCacheHandler,
  subcommandHandlers,
} from './subcommands.js';
import { runtimeInfoHandler } from './runtime-info.js';
import { agentcardHandler } from './agentcard.js';
import { bestPracticesAuditHandler } from './best-practices-audit.js';
// sync was renamed to refresh (#694). refreshHandler exposes both 'refresh'
// (primary) and 'sync' (deprecated alias) to preserve backward compatibility.
import { refreshHandler } from './refresh.js';
import { regenerateHandler, regenerateHandlers } from './regenerate.js';
import { workspaceContextHandler, workspaceContextHandlers } from './workspace-context.js';
import { artifactsHandler, artifactsHandlers } from './artifacts.js';
import { effectHandler, effectHandlers } from './effect.js';
import { checkpointHandler, checkpointHandlers } from './checkpoint.js';
import { mcHandler, mcHandlers } from './mc.js';
import { missionHandlers } from './mission.js';
import { sdlcAccelerateHandler } from './sdlc-accelerate.js';
import { teamHandler, teamHandlers } from './team.js';
import { installHandler } from './install.js';
import { packagesHandler } from './packages.js';
import { marketplaceHandler } from './marketplace.js';
import { initHandler } from './init.js';
import { setupHandler } from './setup.js';
import { setupGenerateHandler, setupRunHandler, setupValidateHandler } from './setup-manifest.js';
import { runHandler } from './run.js';
import { stewardHandler, stewardHandlers } from './steward.js';
import { serveHandler } from './serve.js';
import { lintHandler } from './lint.js';
import { feedbackHandler } from './feedback.js';
import { sessionHandler } from './session.js';
import { sessionsHandler } from './sessions.js';
import { sandboxHandler, sandboxHandlers } from './sandbox.js';
import { diagnoseHandler } from './diagnose.js';
import { localExecutorHandler, localExecutorServeHandler } from './local-executor.js';
import { executionModeHandler } from './execution-mode.js';
import { repoAccessHandler, repoAccessHandlers } from './repo-access.js';
import { issueHandler, issueAuditHandler } from './issues.js';
import { cockpitHandler } from './cockpit.js';
import { commandLogHandler } from './command-log.js';
import { skillUsageHandler } from './skill-usage.js';
import { modelsHandler } from './models.js';
import { rolesHandler } from './roles.js';
import { versionsHandler } from './resource-versions.js';
import { jobHandler } from './job.js';
import { costReportHandler } from './cost-report.js';
import { metricsTokensHandler } from './metrics-tokens.js';
import { evidenceHandler } from './evidence.js';
import { artifactVerifyHandler } from './artifact-verify.js';
import { writingHandler } from './writing.js';
import { writerProfileHandler } from './writer-profile.js';
import { botHandoffHandler } from './bot-handoff.js';
import { buildVerifyHandler } from './build-verify.js';
import { outputModeHandler } from './output-mode.js';
import { installationHandler } from './installation.js';
import { uhpHandler } from './uhp.js';
import { schemaHandler } from './schema.js';
import { datasetHandler } from './dataset.js';
import { rulesHandler } from './rules.js';
import { decisionHandler } from './decision.js';
import { gatesHandler } from './gates.js';

import type { CommandHandler } from './types.js';

// Re-export individual handlers
export {
  helpHandler,
  versionHandler,
  authHandler,
  doctorHandler,
  contextFirewallHandler,
  updateHandler,
  refreshHandler,
  regenerateHandler,
  workspaceContextHandler,

  useHandler,
  listHandler,
  removeHandler,
  promoteHandler,
  installHandler,
  packagesHandler,
  marketplaceHandler,
  initHandler,
  setupHandler,
  setupGenerateHandler,
  setupRunHandler,
  setupValidateHandler,
  issueHandler,
  issueAuditHandler,
  runHandler,
  jobHandler,
  costReportHandler,
  metricsTokensHandler,
  evidenceHandler,
  artifactVerifyHandler,
  outputModeHandler,
  writerProfileHandler,
  botHandoffHandler,
  buildVerifyHandler,
  writingHandler,
  schemaHandler,
  datasetHandler,
  decisionHandler,
  rulesHandler,
  gatesHandler,
  installationHandler,

  newBundleHandler,
  quickrefHandler,
  newProjectHandler,
  sessionHandler,
  sessionsHandler,

  statusHandler,
  wizardHandler,
  migrateWorkspaceHandler,
  rollbackWorkspaceHandler,

  mcpHandler,
  catalogHandler,
  modelsHandler, rolesHandler,
  versionsHandler,
  indexHandler,
  artifactsHandler,
  effectHandler,
  checkpointHandler,
  corpusHandler,
  discoverHandler,
  showHandler,
  featuresHandler,
  skillsHandler,
  configHandler,
  opsHandler,
  storageHandler,
  activityLogHandler,
  commandLogHandler,
  skillUsageHandler,
  kbHandler,
  memoryHandler,
  reflectionsHandler,
  provenanceHandler,
  researchStoreHandler,
  researchQueryHandler,
  runtimeInfoHandler,
  agentcardHandler,
  uhpHandler,

  chunkHandler,
  fanoutHandler,
  rlmPrepHandler,
  rlmSearchHandler,
  rlmStatusCliHandler,
  rlmCacheHandler,

  prefillCardsHandler,
  contributeStartHandler,
  validateMetadataHandler,
  skillLintHandler,
  cockpitHandler,

  installPluginHandler,
  uninstallPluginHandler,
  pluginStatusHandler,
  packagePluginHandler,
  packageAllPluginsHandler,

  addAgentHandler,
  addCommandHandler,
  addSkillHandler,
  addBehaviorHandler,
  addTemplateHandler,
  scaffoldAddonHandler,
  scaffoldExtensionHandler,
  scaffoldFrameworkHandler,

  behaviorHandler,
  daemonHandler,
  daemonInitHandler,
  housekeeperHandler,

  ralphHandler,
  ralphStatusHandler,
  ralphAbortHandler,
  ralphResumeHandler,
  ralphAttachHandler,
  ralphExternalHandler,
  ralphMemoryHandler,
  ralphConfigHandler,

  mcHandler,

  sdlcAccelerateHandler,

  bestPracticesAuditHandler,

  teamHandler,

  stewardHandler,

  serveHandler,

  localExecutorHandler,
  localExecutorServeHandler,

  sandboxHandler,

  diagnoseHandler,
  executionModeHandler,

  repoAccessHandler,

  lintHandler,
};

// Re-export handler arrays
export {
  workspaceHandlers,
  utilityHandlers,
  scaffoldingHandlers,
  housekeeperHandlers,
  ralphHandlers,
  subcommandHandlers,
  mcHandlers,
  missionHandlers,
  teamHandlers,
  stewardHandlers,
  regenerateHandlers,
  workspaceContextHandlers,
  artifactsHandlers,
  effectHandlers,
  checkpointHandlers,
  daemonHandlers,
  sandboxHandlers,
  repoAccessHandlers,
};

/**
 * All registered command handlers
 *
 * Used by the registry to build the command routing table.
 */
export const allHandlers: CommandHandler[] = [
  hooksHandler,
  helpHandler,
  versionHandler,
  authHandler,
  doctorHandler,
  contextFirewallHandler,
  updateHandler,
  refreshHandler,
  installationHandler,
  regenerateHandler,
  workspaceContextHandler,

  useHandler,
  listHandler,
  removeHandler,
  promoteHandler,
  installHandler,
  packagesHandler,
  marketplaceHandler,

  newBundleHandler,
  quickrefHandler,
  newProjectHandler,
  initHandler,
  setupHandler,
  setupGenerateHandler,
  setupRunHandler,
  setupValidateHandler,
  issueHandler,
  issueAuditHandler,
  runHandler,
  jobHandler,
  costReportHandler,
  metricsTokensHandler,
  evidenceHandler,
  artifactVerifyHandler,
  outputModeHandler,
  writerProfileHandler,
  botHandoffHandler,
  buildVerifyHandler,
  writingHandler,
  schemaHandler,
  datasetHandler,
  decisionHandler,
  rulesHandler,
  gatesHandler,

  ...workspaceHandlers,

  mcpHandler,
  catalogHandler,
  modelsHandler, rolesHandler,
  versionsHandler,
  indexHandler,
  artifactsHandler,
  effectHandler,
  checkpointHandler,
  corpusHandler,
  discoverHandler,
  showHandler,
  featuresHandler,
  skillsHandler,
  runtimeInfoHandler,
  agentcardHandler,
  uhpHandler,

  prefillCardsHandler,
  contributeStartHandler,
  validateMetadataHandler,
  skillLintHandler,
  cockpitHandler,

  installPluginHandler,
  uninstallPluginHandler,
  pluginStatusHandler,
  packagePluginHandler,
  packageAllPluginsHandler,

  ...scaffoldingHandlers,

  ...ralphHandlers,

  ...mcHandlers,
  ...missionHandlers,

  ...teamHandlers,

  ...stewardHandlers,

  sdlcAccelerateHandler,

  bestPracticesAuditHandler,

  ...daemonHandlers,
  ...housekeeperHandlers,

  configHandler,
  executionModeHandler,

  opsHandler,

  storageHandler,

  activityLogHandler,

  commandLogHandler,

  skillUsageHandler,

  kbHandler,

  memoryHandler,

  reflectionsHandler,

  provenanceHandler,

  researchStoreHandler,
  researchQueryHandler,

  chunkHandler,
  fanoutHandler,
  rlmPrepHandler,
  rlmSearchHandler,
  rlmStatusCliHandler,
  rlmCacheHandler,

  serveHandler,

  localExecutorHandler,
  localExecutorServeHandler,

  ...sandboxHandlers,

  diagnoseHandler,

  lintHandler,

  feedbackHandler,

  sessionHandler,
  sessionsHandler,

  ...repoAccessHandlers,
];

export { buildAliasMap, buildHandlerMap, resolveHandler, getHandlersByCategory, getHandlerCount, getAliasCount } from './handler-registry.js';
