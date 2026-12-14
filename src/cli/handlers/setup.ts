import { repositoryDeliveryDefaults } from '../../config/repository-delivery-defaults.js';
import { boundedSpawnSync } from '../../process/bounded-child-process.mjs';
import { helperEnvironment, HELPER_ENV_ALLOWLIST } from '../../process/cli-command.mjs';
import { readPrivateValueFile } from '../../auth/sensitive-input.js';
import { setupJev } from '../../decision/driver.js';
import { existsSync } from 'fs';
import type { Interface as ReadlineInterface } from 'readline';
import type {
  AiwgConfig,
  DeliveryConfig,
  IssueProviderConfig,
  RemotesConfig,
  SecondaryRemote,
} from '../../config/aiwg-config.js';
import {
  emptyConfig,
  FORCE_PUSH_POLICY_ALIAS_NOTE,
  normalizeForcePushPolicy as normalizeForcePushPolicyShared,
  getConfigPath,
  getProjectDir,
  readAiwgConfig,
  resolveRemoteProvider,
  VALID_PROVIDERS,
  writeAiwgConfig,
} from '../../config/aiwg-config.js';
import { AiwgError, EXIT_CODES } from '../errors.js';
import { askChoice, askConsent, askString, askYesNo, createPromptInterface, createSecretPromptInterface } from '../prompt-utils.js';
import * as ui from '../ui.js';
import type { CommandHandler, HandlerContext, HandlerResult } from './types.js';
import { join } from 'node:path';
import { validateJevOptions } from './guided-setup.js';
import { validateParallelismConfig } from '../../config/aiwg-config.js';
import { readFile } from 'node:fs/promises';
import { discoverInventory } from '../../discovery/index.js';
import {
  applyGuidedPlan,
  configPathFor,
  credentialReferenceFor,
  defaultPlanReviewIO,
  projectRootForWorkspace,
  renderHumanReview,
  reviewGuidedPlan,
  type PlanApplyIO,
} from '../../discovery/plan-apply.js';
import { readSetupPlan, writeSetupPlan } from '../../discovery/plan-store.js';
import type { CredentialReference, PlannedAction, SetupPlan } from '../../discovery/plan-types.js';
import { workspaceSlug } from '../../discovery/interview.js';
import type { DiscoveryInventory } from '../../discovery/types.js';
import { registerProjectMemory } from '../../memory/project-registry.js';
import { verifyProviderDeployment } from '../services/deployment-verification.js';
import { projectAiwgPath } from '../../config/project-artifacts.js';
import { useHandler } from './use.js';
import { normalizeProviderDefinitionId } from '../../providers/provider-definitions.js';
import { isInteractive } from '../env.js';
import { requireFlagValue as strictFlagValue, MissingFlagValueError } from '../flag-parsing.js';
import { parseGuidedSetupFlags, runGuidedSetup } from './guided-setup.js';
import { DEFAULT_SCRIPTS, parseInitArgInputs } from './init.js';
import type { PlanValue } from '../../discovery/plan-types.js';
import {
  detectInstalledWorkerClis,
  evaluateWorkerDispatchOffer,
  workerDispatchOfferHintWithArg,
  workerDispatchOfferQuestion,
  WORKER_DISPATCH_ARG_VALUES,
  type WorkerDispatchOfferDecision,
} from '../../models/worker-dispatch-offer.js';

type IssueProvider = IssueProviderConfig;
type DeliveryMode = 'direct' | 'feature-branch' | 'pr-required';
type ForcePushPolicy = 'never' | 'own-branch-only' | 'allowed';
type LegacyForcePushPolicy = 'main-only-blocked';
type SigningFormat = 'openpgp' | 'ssh' | 'x509';
type TrackerVia = 'tea' | 'gh' | 'mcp' | 'api';

export interface GitRemoteInfo {
  name: string;
  fetchUrl?: string;
  pushUrl?: string;
  provider: 'github' | 'gitlab' | 'gitea' | 'unknown';
}

export interface SetupProjectOptions {
  projectDir: string;
  nonInteractive?: boolean;
  dryRun?: boolean;
  json?: boolean;
  yes?: boolean;
  primary?: string;
  issueTracker?: string;
  customerIssueTracker?: string;
  ci?: string;
  issueProvider?: IssueProvider;
  customerIssueProvider?: IssueProvider;
  deliveryMode?: DeliveryMode;
  defaultBranch?: string;
  requireCiGreen?: boolean;
  ciTiming?: DeliveryConfig['ci_timing'];
  autoCloseIssues?: boolean;
  issueCommentOnCycle?: boolean;
  forcePushPolicy?: ForcePushPolicy;
  requireSignedCommits?: boolean;
  committerName?: string;
  committerEmail?: string;
  signingFormat?: SigningFormat;
  signingKey?: string;
  signingEnforce?: 'commits' | 'tags' | 'all';
  trackerActorLogin?: string;
  trackerActorVia?: TrackerVia;
  customerTrackerActorLogin?: string;
  customerTrackerActorVia?: TrackerVia;
  providers?: string[];
  confirm?: boolean;
  /**
   * Set by the interactive wizard when the worker-dispatch opt-in question
   * was asked and answered (#3050), or directly by `--worker-dispatch
   * enable|decline` (#3062) — either way, applying it to the plan clears
   * `workerDispatchOffer.shouldOffer`, which is also how the explicit flag
   * suppresses the interactive question (see `applyInteractivePrompts`).
   */
  workerDispatchChoice?: 'enable' | 'decline';
}

export interface SetupProjectPlan {
  projectDir: string;
  configPath: string;
  existing: AiwgConfig | null;
  next: AiwgConfig;
  remotes: GitRemoteInfo[];
  issueProvider: IssueProvider;
  warnings: string[];
  diff: string;
  /** Whether to offer/hint turning `parallelism.worker_dispatch` on (#3050). */
  workerDispatchOffer: WorkerDispatchOfferDecision;
}

const DELIVERY_MODES: DeliveryMode[] = ['pr-required', 'feature-branch', 'direct'];
const FORCE_PUSH_POLICIES: ForcePushPolicy[] = ['never', 'own-branch-only', 'allowed'];
const ISSUE_PROVIDERS: IssueProvider[] = ['gitea', 'github', 'local'];
const SIGNING_FORMATS: SigningFormat[] = ['openpgp', 'ssh', 'x509'];
const TRACKER_VIA: TrackerVia[] = ['tea', 'gh', 'mcp', 'api'];

/**
 * A value-taking flag present without a usable value is a usage error, not
 * "not given" (#3062 review item 11) — delegates to the shared strict
 * parser, translating its `MissingFlagValueError` into this file's own
 * `AiwgError`/`EXIT_CODES.USAGE` convention. `precedence: 'first'` matches
 * this command's own pre-#3062 behavior (a hand-rolled loop that returned
 * on the first match) — unchanged by the shared parser's second-round fix
 * (#3062 second review, finding 4).
 */
function flagValue(args: readonly string[], ...names: string[]): string | undefined {
  try {
    return strictFlagValue(args, {}, ...names);
  } catch (err) {
    if (err instanceof MissingFlagValueError) {
      throw new AiwgError({
        code: 'ERR_USAGE_MISSING_FLAG_VALUE',
        message: `${err.message}.`,
        exitCode: EXIT_CODES.USAGE,
      });
    }
    throw err;
  }
}

function boolFlag(args: readonly string[], name: string): boolean {
  return args.includes(name);
}

function parseBooleanFlag(args: readonly string[], name: string): boolean | undefined {
  const value = flagValue(args, name);
  if (value === undefined) return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new AiwgError({
    code: 'ERR_INVALID_VALUE',
    message: `${name} must be true or false`,
    exitCode: EXIT_CODES.USAGE,
  });
}

function parseEnum<T extends string>(value: string | undefined, allowed: readonly T[], field: string): T | undefined {
  if (value === undefined) return undefined;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new AiwgError({
    code: 'ERR_INVALID_VALUE',
    message: `${field} must be one of: ${allowed.join(', ')}`,
    exitCode: EXIT_CODES.USAGE,
  });
}

function parseStringList(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  return raw.split(',').map(s => s.trim()).filter(Boolean);
}

function parseProviders(raw: string, fallback: string[]): string[] {
  const providers = parseStringList(raw);
  return providers && providers.length > 0 ? normalizeProviders(providers) : fallback;
}

function normalizeProviders(providers: string[]): string[] {
  return providers.map(provider => normalizeProviderDefinitionId(provider) ?? provider);
}

export function parseSetupProjectOptions(ctx: HandlerContext): SetupProjectOptions {
  const args = ctx.args;
  return {
    projectDir: getProjectDir(ctx, args),
    dryRun: ctx.dryRun || boolFlag(args, '--dry-run'),
    json: boolFlag(args, '--json'),
    yes: boolFlag(args, '--yes'),
    nonInteractive: boolFlag(args, '--non-interactive') || boolFlag(args, '--yes'),
    primary: flagValue(args, '--primary'),
    issueTracker: flagValue(args, '--issue-tracker'),
    customerIssueTracker: flagValue(args, '--customer-issue-tracker'),
    ci: flagValue(args, '--ci'),
    issueProvider: parseEnum(flagValue(args, '--issue-provider'), ISSUE_PROVIDERS, '--issue-provider'),
    customerIssueProvider: parseEnum(flagValue(args, '--customer-issue-provider'), ISSUE_PROVIDERS, '--customer-issue-provider'),
    deliveryMode: parseEnum(flagValue(args, '--delivery-mode'), DELIVERY_MODES, '--delivery-mode'),
    defaultBranch: flagValue(args, '--default-branch'),
    requireCiGreen: parseBooleanFlag(args, '--require-ci-green'),
    ciTiming: parseEnum(flagValue(args, '--ci-timing'), ['before-merge', 'after-merge'] as const, '--ci-timing'),
    autoCloseIssues: parseBooleanFlag(args, '--auto-close-issues'),
    issueCommentOnCycle: parseBooleanFlag(args, '--issue-comment-on-cycle'),
    forcePushPolicy: parseEnum(flagValue(args, '--force-push-policy'), FORCE_PUSH_POLICIES, '--force-push-policy'),
    requireSignedCommits: parseBooleanFlag(args, '--require-signed-commits'),
    committerName: flagValue(args, '--committer-name'),
    committerEmail: flagValue(args, '--committer-email'),
    signingFormat: parseEnum(flagValue(args, '--signing-format'), SIGNING_FORMATS, '--signing-format'),
    signingKey: flagValue(args, '--signing-key'),
    signingEnforce: parseEnum(flagValue(args, '--signing-enforce'), ['commits', 'tags', 'all'] as const, '--signing-enforce'),
    trackerActorLogin: flagValue(args, '--tracker-actor-login'),
    trackerActorVia: parseEnum(flagValue(args, '--tracker-actor-via'), TRACKER_VIA, '--tracker-actor-via'),
    customerTrackerActorLogin: flagValue(args, '--customer-tracker-actor-login'),
    customerTrackerActorVia: parseEnum(flagValue(args, '--customer-tracker-actor-via'), TRACKER_VIA, '--customer-tracker-actor-via'),
    // #3062: answers the worker-dispatch question directly, with or without
    // a terminal, and suppresses the interactive question below (see
    // `SetupProjectOptions.workerDispatchChoice`'s doc comment).
    workerDispatchChoice: parseEnum(flagValue(args, '--worker-dispatch'), WORKER_DISPATCH_ARG_VALUES, '--worker-dispatch'),
    providers: (() => {
      const providers = parseStringList(flagValue(args, '--providers'));
      return providers ? normalizeProviders(providers) : undefined;
    })(),
  };
}

export function detectGitRemotes(projectDir: string): GitRemoteInfo[] {
  const result = boundedSpawnSync('git', ['-C', projectDir, 'remote', '-v'], 'quick', {
    env: helperEnvironment(),
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (result.status !== 0) return [];

  const byName = new Map<string, GitRemoteInfo>();
  for (const line of result.stdout.split(/\r?\n/)) {
    const match = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/.exec(line.trim());
    if (!match) continue;
    const [, name, url, kind] = match;
    const current = byName.get(name) ?? { name, provider: 'unknown' as const };
    if (kind === 'fetch') current.fetchUrl = url;
    if (kind === 'push') current.pushUrl = url;
    current.provider = resolveRemoteProvider(current.fetchUrl ?? current.pushUrl ?? '');
    byName.set(name, current);
  }
  return [...byName.values()];
}

function gitConfig(projectDir: string, key: string): string | undefined {
  const result = boundedSpawnSync('git', ['-C', projectDir, 'config', '--get', key], 'quick', {
    env: helperEnvironment(),
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const value = result.stdout.trim();
  return result.status === 0 && value ? value : undefined;
}

function choosePrimary(remotes: GitRemoteInfo[]): string {
  return remotes.find(r => r.name === 'origin')?.name ?? remotes[0]?.name ?? 'origin';
}

function chooseIssueProvider(remote: GitRemoteInfo | undefined, hasLocalIssues: boolean): IssueProvider {
  if (hasLocalIssues) return 'local';
  if (remote?.provider === 'github') return 'github';
  if (remote?.provider === 'gitea') return 'gitea';
  return 'gitea';
}

function secondaryRemotes(remotes: GitRemoteInfo[], primary: string, issueTracker: string, ci: string): SecondaryRemote[] {
  return remotes
    .filter(r => r.name !== primary && r.name !== issueTracker && r.name !== ci)
    .map((r) => ({
      name: r.name,
      purpose: r.provider === 'github' ? 'public-mirror' : 'mirror',
      push_on_release: false,
    }));
}

function normalizeForcePushPolicy(
  value: DeliveryConfig['force_push_policy'] | LegacyForcePushPolicy | undefined,
  warnings: string[],
): ForcePushPolicy | undefined {
  const { policy, deprecatedFrom } = normalizeForcePushPolicyShared(value);
  if (deprecatedFrom) {
    warnings.push(`delivery.force_push_policy=${deprecatedFrom} is a legacy alias; setup normalized it to ${policy}. ${FORCE_PUSH_POLICY_ALIAS_NOTE}`);
  }
  return policy;
}

function cloneConfig(config: AiwgConfig): AiwgConfig {
  return JSON.parse(JSON.stringify(config)) as AiwgConfig;
}

function previewBlocks(config: AiwgConfig): Record<string, unknown> {
  return {
    providers: config.providers,
    remotes: config.remotes ?? null,
    delivery: config.delivery ?? null,
  };
}

function formatPreviewDiff(before: AiwgConfig | null, after: AiwgConfig): string {
  const beforeText = JSON.stringify(before ? previewBlocks(before) : null, null, 2);
  const afterText = JSON.stringify(previewBlocks(after), null, 2);
  return [
    '--- current project policy',
    beforeText,
    '+++ proposed project policy',
    afterText,
  ].join('\n');
}

function validateSetupConfig(config: AiwgConfig, remotes: GitRemoteInfo[], issueProvider: IssueProvider): string[] {
  const errors: string[] = [];
  const remoteNames = new Set(remotes.map(r => r.name));
  const checkRemote = (field: string, value: string | undefined) => {
    if (!value) errors.push(`${field} is required`);
    if (value && value !== 'local' && remoteNames.size > 0 && !remoteNames.has(value)) {
      errors.push(`${field} references '${value}', which is not a detected git remote`);
    }
  };

  checkRemote('remotes.primary', config.remotes?.primary);
  if (issueProvider === 'local') {
    if (config.remotes?.issue_tracker !== 'local') errors.push('local issue store requires remotes.issue_tracker = "local"');
  } else {
    checkRemote('remotes.issue_tracker', config.remotes?.issue_tracker);
  }
  if (config.remotes?.issue_provider && !ISSUE_PROVIDERS.includes(config.remotes.issue_provider as IssueProvider)) {
    errors.push('remotes.issue_provider is invalid');
  }
  if (config.remotes?.customer_issue_tracker) {
    checkRemote('remotes.customer_issue_tracker', config.remotes.customer_issue_tracker);
  }
  if (config.remotes?.customer_issue_provider && !ISSUE_PROVIDERS.includes(config.remotes.customer_issue_provider as IssueProvider)) {
    errors.push('remotes.customer_issue_provider is invalid');
  }
  checkRemote('remotes.ci', config.remotes?.ci);

  if (!DELIVERY_MODES.includes(config.delivery?.mode as DeliveryMode)) errors.push('delivery.mode is invalid');
  if (!config.delivery?.default_branch) errors.push('delivery.default_branch is required');
  if (!FORCE_PUSH_POLICIES.includes(config.delivery?.force_push_policy as ForcePushPolicy)) errors.push('delivery.force_push_policy is invalid');
  if (config.delivery?.require_signed_commits && !config.delivery.signing?.key && !config.delivery.signing?.key_file) {
    errors.push('delivery.require_signed_commits=true requires delivery.signing.key or delivery.signing.key_file');
  }
  if (config.delivery?.signing?.format && !SIGNING_FORMATS.includes(config.delivery.signing.format as SigningFormat)) {
    errors.push('delivery.signing.format is invalid');
  }
  if (config.remotes?.tracker_actor?.via && !TRACKER_VIA.includes(config.remotes.tracker_actor.via as TrackerVia)) {
    errors.push('remotes.tracker_actor.via is invalid');
  }
  if (config.remotes?.customer_tracker_actor?.via && !TRACKER_VIA.includes(config.remotes.customer_tracker_actor.via as TrackerVia)) {
    errors.push('remotes.customer_tracker_actor.via is invalid');
  }
  if (!config.providers.every(p => (VALID_PROVIDERS as readonly string[]).includes(p))) {
    errors.push('providers contains an unknown AIWG provider');
  }

  return errors;
}

export async function buildSetupProjectPlan(options: SetupProjectOptions): Promise<SetupProjectPlan> {
  const existing = await readAiwgConfig(options.projectDir);
  const base = cloneConfig(existing ?? emptyConfig(options.providers ?? ['claude']));
  if (options.providers) base.providers = options.providers;

  const remotes = detectGitRemotes(options.projectDir);
  const primary = options.primary ?? base.remotes?.primary ?? choosePrimary(remotes);
  const primaryRemote = remotes.find(r => r.name === primary);
  const hasLocalIssues = existsSync(projectAiwgPath(options.projectDir, 'issues', 'config.json'));
  const issueProvider = options.issueProvider ?? chooseIssueProvider(primaryRemote, hasLocalIssues);
  const warnings: string[] = [];
  const issueTracker = issueProvider === 'local'
    ? 'local'
    : options.issueTracker ?? base.remotes?.issue_tracker ?? primary;
  const ci = options.ci ?? base.remotes?.ci ?? primary;
  const customerIssueTracker = options.customerIssueTracker ?? base.remotes?.customer_issue_tracker;
  const customerIssueProvider = options.customerIssueProvider ?? base.remotes?.customer_issue_provider;

  const remotesConfig: RemotesConfig = {
    primary,
    issue_tracker: issueTracker,
    issue_provider: issueProvider,
    ci,
    ...(customerIssueTracker ? { customer_issue_tracker: customerIssueTracker } : {}),
    ...(customerIssueProvider ? { customer_issue_provider: customerIssueProvider } : {}),
    secondary: base.remotes?.secondary ?? secondaryRemotes(remotes, primary, issueTracker, ci),
  };
  const trackerLogin = options.trackerActorLogin ?? base.remotes?.tracker_actor?.login;
  const trackerVia = options.trackerActorVia ?? base.remotes?.tracker_actor?.via ?? (issueProvider === 'github' ? 'gh' : issueProvider === 'gitea' ? 'tea' : undefined);
  if (trackerLogin || trackerVia || base.remotes?.tracker_actor?.forbid_actors) {
    remotesConfig.tracker_actor = {
      ...(base.remotes?.tracker_actor ?? {}),
      ...(trackerLogin ? { login: trackerLogin } : {}),
      ...(trackerVia ? { via: trackerVia } : {}),
    };
  }
  const customerTrackerLogin = options.customerTrackerActorLogin ?? base.remotes?.customer_tracker_actor?.login;
  const customerTrackerVia = options.customerTrackerActorVia ?? base.remotes?.customer_tracker_actor?.via
    ?? (customerIssueProvider === 'github' ? 'gh' : customerIssueProvider === 'gitea' ? 'tea' : undefined);
  if (customerTrackerLogin || customerTrackerVia || base.remotes?.customer_tracker_actor?.forbid_actors) {
    remotesConfig.customer_tracker_actor = {
      ...(base.remotes?.customer_tracker_actor ?? {}),
      ...(customerTrackerLogin ? { login: customerTrackerLogin } : {}),
      ...(customerTrackerVia ? { via: customerTrackerVia } : {}),
    };
  }

  const existingDelivery = base.delivery ?? {};
  const delivery: DeliveryConfig = {
    ...existingDelivery,
    mode: options.deliveryMode ?? existing?.delivery?.mode ?? repositoryDeliveryDefaults(options.projectDir, primary).mode,
    default_branch: options.defaultBranch ?? existing?.delivery?.default_branch ?? repositoryDeliveryDefaults(options.projectDir, primary).default_branch,
    require_ci_green: options.requireCiGreen ?? existingDelivery.require_ci_green ?? true,
    ci_timing: options.ciTiming ?? existingDelivery.ci_timing ?? 'before-merge',
    auto_close_issues: options.autoCloseIssues ?? existingDelivery.auto_close_issues ?? true,
    issue_comment_on_cycle: options.issueCommentOnCycle ?? existingDelivery.issue_comment_on_cycle ?? true,
    require_signed_commits: options.requireSignedCommits ?? existingDelivery.require_signed_commits ?? false,
  };
  delivery.force_push_policy = (
    options.forcePushPolicy
    ?? normalizeForcePushPolicy(existingDelivery.force_push_policy as DeliveryConfig['force_push_policy'] | LegacyForcePushPolicy | undefined, warnings)
    ?? 'never'
  );

  const committerName = options.committerName ?? existingDelivery.committer?.name ?? gitConfig(options.projectDir, 'user.name');
  const committerEmail = options.committerEmail ?? existingDelivery.committer?.email ?? gitConfig(options.projectDir, 'user.email');
  if (committerName || committerEmail) {
    delivery.committer = {
      ...(committerName ? { name: committerName } : {}),
      ...(committerEmail ? { email: committerEmail } : {}),
    };
  }

  const signingFormat = options.signingFormat ?? existingDelivery.signing?.format;
  const signingKey = options.signingKey ?? existingDelivery.signing?.key ?? gitConfig(options.projectDir, 'user.signingkey');
  const signingEnforce = options.signingEnforce ?? existingDelivery.signing?.enforce;
  if (signingFormat || signingKey || signingEnforce || existingDelivery.signing?.key_file || existingDelivery.signing?.program) {
    delivery.signing = {
      ...(existingDelivery.signing ?? {}),
      ...(signingFormat ? { format: signingFormat } : {}),
      ...(signingKey ? { key: signingKey } : {}),
      ...(signingEnforce ? { enforce: signingEnforce } : {}),
    };
  }

  base.remotes = remotesConfig;
  base.delivery = delivery;

  // #3050: apply an already-made worker-dispatch opt-in choice (from the
  // interactive wizard), then recompute whether any surface should still
  // offer/hint it — a choice just applied here always clears the offer.
  // The decline is a setup/onboarding preference, not worker policy, so it
  // lives in `setup`, not in the frozen `parallelism` contract fragment
  // (B-OG-29).
  if (options.workerDispatchChoice === 'enable') {
    base.parallelism = { ...base.parallelism, worker_dispatch: true };
  } else if (options.workerDispatchChoice === 'decline') {
    base.setup = { ...base.setup, worker_dispatch_offer: 'declined' };
  }
  const workerDispatchOffer = evaluateWorkerDispatchOffer(base.parallelism, base.setup, detectInstalledWorkerClis());

  if (primaryRemote?.provider === 'unknown' && issueProvider !== 'local') {
    warnings.push(`Remote '${primary}' is self-hosted or unknown; provider '${issueProvider}' was selected explicitly/defaulted.`);
  }
  if (delivery.mode === 'direct') {
    warnings.push('Direct delivery writes to the default branch; keep force_push_policy=never unless a maintainer explicitly approves otherwise.');
  }
  if (issueProvider === 'local' && !hasLocalIssues) {
    warnings.push('Local issue store selected; run `aiwg issue init --prefix <KEY>` if .aiwg/issues is not initialized yet.');
  }

  const errors = validateSetupConfig(base, remotes, issueProvider);
  if (errors.length > 0) {
    throw new AiwgError({
      code: 'ERR_INVALID_PROJECT_SETUP',
      message: `Project setup choices are inconsistent:\n  - ${errors.join('\n  - ')}`,
      exitCode: EXIT_CODES.CONFIG,
    });
  }

  return {
    projectDir: options.projectDir,
    configPath: getConfigPath(options.projectDir),
    existing,
    next: base,
    remotes,
    issueProvider,
    warnings,
    diff: formatPreviewDiff(existing, base),
    workerDispatchOffer,
  };
}

export async function applyInteractivePrompts(
  plan: SetupProjectPlan,
  rl: ReadlineInterface,
  signal?: AbortSignal,
  supplied: Partial<SetupProjectOptions> = {},
): Promise<SetupProjectOptions> {
  const remoteNames = plan.remotes.map(r => r.name);
  const current = plan.next;
  // Enter accepts the default shown in brackets. askString returns '' for an
  // empty answer (its fallback applies only on timeout), which left these
  // fields blank and failed plan validation (#4764).
  const askDefault = async (prompt: string, fallback: string): Promise<string> =>
    (await askString(rl, prompt, fallback, signal)) || fallback;
  console.log('');
  console.log('Detected git remotes:');
  for (const remote of plan.remotes) {
    const url = remote.fetchUrl ?? remote.pushUrl ?? '(no url)';
    console.log(`  - ${remote.name}: ${url} [${remote.provider}]`);
  }
  if (plan.remotes.length === 0) console.log('  (none)');

  // #3062 review item 10: a value already supplied by flag is never
  // re-asked — only the fields `supplied` leaves `undefined` prompt here.
  // `??`'s right-hand side is only evaluated when the left is nullish, so
  // a supplied value skips the corresponding `ask*` call entirely.
  const primary = supplied.primary ?? (remoteNames.length > 0
    ? await askChoice(rl, `Primary remote [${current.remotes?.primary}]: `, remoteNames, current.remotes?.primary, signal)
    : await askDefault(`Primary remote [${current.remotes?.primary}]: `, current.remotes?.primary ?? 'origin'));
  const issueProvider = supplied.issueProvider
    ?? await askChoice(rl, `Issue provider (${ISSUE_PROVIDERS.join('/')}): `, ISSUE_PROVIDERS, plan.issueProvider, signal);
  const issueTracker = issueProvider === 'local'
    ? 'local'
    : supplied.issueTracker ?? (remoteNames.length > 0
      ? await askChoice(rl, `Issue tracker remote [${current.remotes?.issue_tracker}]: `, remoteNames, current.remotes?.issue_tracker, signal)
      : await askDefault(`Issue tracker remote [${current.remotes?.issue_tracker}]: `, current.remotes?.issue_tracker ?? primary));
  const ci = supplied.ci ?? (remoteNames.length > 0
    ? await askChoice(rl, `CI remote [${current.remotes?.ci}]: `, remoteNames, current.remotes?.ci, signal)
    : await askDefault(`CI remote [${current.remotes?.ci}]: `, current.remotes?.ci ?? primary));
  const deliveryMode = supplied.deliveryMode
    ?? await askChoice(rl, `Delivery mode (${DELIVERY_MODES.join('/')}): `, DELIVERY_MODES, current.delivery?.mode as DeliveryMode, signal);
  const defaultBranch = supplied.defaultBranch
    ?? await askDefault(`Default branch [${current.delivery?.default_branch}]: `, current.delivery?.default_branch ?? 'main');
  const requireCiGreen = supplied.requireCiGreen
    ?? await askYesNo(rl, 'Require CI green before done? [Y/n]: ', current.delivery?.require_ci_green ?? true, signal);
  const ciTiming = supplied.ciTiming ?? await askChoice(rl, 'CI timing (before-merge/after-merge): ', ['before-merge', 'after-merge'], current.delivery?.ci_timing ?? 'before-merge', signal);
  const autoCloseIssues = supplied.autoCloseIssues
    ?? await askYesNo(rl, 'Let agents close the issues you asked them to fix, once the fix is merged and checked? [Y/n]: ', current.delivery?.auto_close_issues ?? true, signal);
  const forcePushPolicy = supplied.forcePushPolicy
    ?? await askChoice(rl, `Force-push policy (${FORCE_PUSH_POLICIES.join('/')}): `, FORCE_PUSH_POLICIES, current.delivery?.force_push_policy as ForcePushPolicy, signal);
  const requireSignedCommits = supplied.requireSignedCommits
    ?? await askYesNo(rl, 'Require signed delivery commits? [y/N]: ', current.delivery?.require_signed_commits ?? false, signal);
  const providers = supplied.providers
    ?? parseProviders(await askString(rl, `Providers [${current.providers.join(',')}]: `, current.providers.join(','), signal), current.providers);

  // #3050: offer direct worker dispatch, only when there is something to
  // offer (two or more worker CLIs detected, dispatch not already on or
  // declined), and only in a context where the answer could actually be
  // acted on: CI and dry-run never prompt (review item 5) — an unattended
  // CI run could otherwise stall on a prompt timeout, and a dry-run would
  // ask a question whose answer is never written. Both cases fall back to
  // the informational hint at the end of `execute()` instead (via
  // `plan.workerDispatchOffer.shouldOffer` staying true on the rebuilt plan).
  // Strict/distinguishable consent (review items 2 and 4): only an actually
  // answered "no" is recorded as a persistent decline. An explicit
  // `--worker-dispatch` already answers this directly (#3062) — skip the
  // question the same way as every other supplied field.
  let workerDispatchChoice: 'enable' | 'decline' | undefined = supplied.workerDispatchChoice;
  if (!workerDispatchChoice && plan.workerDispatchOffer.shouldOffer && process.env.CI !== 'true' && !supplied.dryRun) {
    console.log('');
    const outcome = await askConsent(rl, workerDispatchOfferQuestion(plan.workerDispatchOffer.detected), undefined, signal);
    if (outcome.kind === 'answered') workerDispatchChoice = outcome.value ? 'enable' : 'decline';
  }

  return {
    projectDir: plan.projectDir,
    providers,
    primary,
    issueProvider,
    issueTracker,
    ci,
    deliveryMode,
    defaultBranch,
    requireCiGreen, ciTiming,
    autoCloseIssues,
    forcePushPolicy,
    requireSignedCommits,
    ...(workerDispatchChoice ? { workerDispatchChoice } : {}),
  };
}

function printPlan(plan: SetupProjectPlan): void {
  console.log(`Project config: ${plan.configPath}`);
  console.log('');
  console.log(plan.diff);
  if (plan.warnings.length > 0) {
    console.log('');
    for (const warning of plan.warnings) ui.warn(warning);
  }
}

// ---------------------------------------------------------------------------
// Guided plan review and apply (#3449 A4).
//
// `--review` renders a saved guided plan per workspace and provider without
// writing anything. `--apply` executes `remainingPlanActions` in dependency
// order through the existing owners: project policy through
// `buildSetupProjectPlan` + `writeAiwgConfig` (the setup/init config owners),
// framework deployment through the `use` handler (consuming its
// `aiwg.use.result.v1` verification), and project registration through the
// project registry owner. Nothing here re-implements those paths.
// ---------------------------------------------------------------------------

/** Legacy policy flags: when any is present, `--dry-run` keeps its legacy preview meaning. */
const LEGACY_SETUP_POLICY_FLAGS = [
  '--primary', '--issue-tracker', '--customer-issue-tracker', '--ci',
  '--issue-provider', '--customer-issue-provider', '--delivery-mode', '--default-branch',
  '--ci-timing', '--require-ci-green', '--auto-close-issues', '--issue-comment-on-cycle', '--force-push-policy',
  '--require-signed-commits', '--committer-name', '--committer-email', '--signing-format',
  '--signing-key', '--signing-enforce', '--tracker-actor-login', '--tracker-actor-via',
  '--customer-tracker-actor-login', '--customer-tracker-actor-via', '--worker-dispatch', '--providers',
];

function hasLegacySetupPolicyFlags(args: readonly string[]): boolean {
  return LEGACY_SETUP_POLICY_FLAGS.some(flag => args.includes(flag) || args.some(arg => arg.startsWith(`${flag}=`)));
}

const GUIDED_INTENT_FRAMEWORK: Record<string, string> = {
  code: 'sdlc', docs: 'writing', ops: 'ops', mixed: 'sdlc',
};

function guidedAnswer(plan: SetupPlan, workspace: string, block: string, topic: string, provider = 'shared'): PlanValue | undefined {
  const projectRoot = projectRootForWorkspace(plan, workspace) ?? workspace;
  return plan.answers[`${block}.${topic}.ws-${workspaceSlug(projectRoot)}.${provider}`]?.value;
}

function guidedProviders(plan: SetupPlan, workspace: string): string[] {
  const projectRoot = projectRootForWorkspace(plan, workspace) ?? workspace;
  const prefix = `tools.provider.ws-${workspaceSlug(projectRoot)}.`;
  return Object.entries(plan.answers)
    .filter(([id, answer]) => id.startsWith(prefix) && answer.value === true)
    .map(([id]) => id.slice(prefix.length))
    .sort();
}

async function writeGuidedProjectConfig(plan: SetupPlan, action: PlannedAction): Promise<string> {
  const asRecord = (value: PlanValue | undefined): Record<string, PlanValue> =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, PlanValue> : {};
  const delivery = asRecord(guidedAnswer(plan, action.workspace, 'capabilities', 'delivery'));
  const signing = guidedAnswer(plan, action.workspace, 'capabilities', 'signing');
  const tracker = asRecord(guidedAnswer(plan, action.workspace, 'capabilities', 'tracker'));
  const team = guidedAnswer(plan, action.workspace, 'intent', 'team');
  const string = (value: PlanValue | undefined): string | undefined => typeof value === 'string' ? value : undefined;
  const boolean = (value: PlanValue | undefined): boolean | undefined => typeof value === 'boolean' ? value : undefined;
  const built = await buildSetupProjectPlan({
    projectDir: action.workspace,
    providers: guidedProviders(plan, action.workspace),
    ...(string(delivery.mode) ? { deliveryMode: string(delivery.mode) as SetupProjectOptions['deliveryMode'] } : {}),
    ...(string(delivery.default_branch) ? { defaultBranch: string(delivery.default_branch) } : {}),
    ...(string(delivery.ci_timing) ? { ciTiming: string(delivery.ci_timing) as SetupProjectOptions['ciTiming'] } : {}),
    ...(boolean(delivery.require_ci_green) !== undefined ? { requireCiGreen: boolean(delivery.require_ci_green) } : {}),
    ...(boolean(delivery.auto_close_issues) !== undefined ? { autoCloseIssues: boolean(delivery.auto_close_issues) } : {}),
    ...(boolean(delivery.issue_comment_on_cycle) !== undefined ? { issueCommentOnCycle: boolean(delivery.issue_comment_on_cycle) } : {}),
    ...(!delivery.force_push_policy && team === 'shared' ? { forcePushPolicy: 'never' as const } : {}),
    ...(string(delivery.force_push_policy) ? { forcePushPolicy: string(delivery.force_push_policy) as SetupProjectOptions['forcePushPolicy'] } : {}),
    ...(signing === false ? { requireSignedCommits: false } : {}),
    ...(typeof (signing as Record<string, PlanValue> | undefined)?.required === 'boolean'
      ? { requireSignedCommits: (signing as Record<string, boolean>).required } : {}),
    ...(string((signing as Record<string, PlanValue>)?.format) ? { signingFormat: string((signing as Record<string, PlanValue>).format) as SetupProjectOptions['signingFormat'] } : {}),
    ...(string((signing as Record<string, PlanValue>)?.key) ? { signingKey: string((signing as Record<string, PlanValue>).key) } : {}),
    ...(string((signing as Record<string, PlanValue>)?.enforce) ? { signingEnforce: string((signing as Record<string, PlanValue>).enforce) as SetupProjectOptions['signingEnforce'] } : {}),
    ...(string(tracker.primary) ? { primary: string(tracker.primary) } : {}),
    ...(string(tracker.issue_tracker) ? { issueTracker: string(tracker.issue_tracker) } : {}),
    ...(string(tracker.issue_provider) ? { issueProvider: string(tracker.issue_provider) as SetupProjectOptions['issueProvider'] } : {}),
    ...(string(tracker.customer_issue_tracker) ? { customerIssueTracker: string(tracker.customer_issue_tracker) } : {}),
    ...(string(tracker.customer_issue_provider) ? { customerIssueProvider: string(tracker.customer_issue_provider) as SetupProjectOptions['customerIssueProvider'] } : {}),
    ...(string(tracker.ci) ? { ci: string(tracker.ci) } : {}),
    ...(string(tracker.tracker_actor_login) ? { trackerActorLogin: string(tracker.tracker_actor_login) } : {}),
    ...(string(tracker.tracker_actor_via) ? { trackerActorVia: string(tracker.tracker_actor_via) as SetupProjectOptions['trackerActorVia'] } : {}),
    ...(string(tracker.customer_tracker_actor_login) ? { customerTrackerActorLogin: string(tracker.customer_tracker_actor_login) } : {}),
    ...(string(tracker.customer_tracker_actor_via) ? { customerTrackerActorVia: string(tracker.customer_tracker_actor_via) as SetupProjectOptions['customerTrackerActorVia'] } : {}),
  });
  // Interview script answers merge on top of the preserved config: init owns
  // the default-script set, setup owns the policy merge above.
  const scripts = asRecord(guidedAnswer(plan, action.workspace, 'tools', 'scripts'));
  let next = built.next;
  if (Object.keys(scripts).length > 0) {
    const merged = { ...(next.scripts ?? {}) };
    if (scripts.defaultScripts === true) {
      for (const [name, command] of Object.entries(DEFAULT_SCRIPTS)) {
        if (!merged[name]) merged[name] = command;
      }
    }
    const custom = scripts.scripts;
    if (custom && typeof custom === 'object' && !Array.isArray(custom)) Object.assign(merged, custom);
    next = { ...next, scripts: merged };
  }
  await writeAiwgConfig(action.workspace, next);
  return `merged guided policy into ${getConfigPath(action.workspace)}`;
}

// configure-provider writes no provider files: provider config files belong
// to the existing deployment owner (`aiwg use`, the `deploy-framework`
// action), which `PLAN_APPLY_KIND_ORDER` runs after every
// configure-provider. An existing file is user-authored and left untouched
// (applied, preserved); a missing one defers to deploy-framework. The
// credential reference was already resolved at apply time by the apply engine
// and is never written anywhere.
async function writeGuidedProviderConfig(plan: SetupPlan, action: PlannedAction, configPath: string | undefined): Promise<string> {
  if (!configPath) throw new Error(`Cannot apply '${action.id}': no provider config path was recorded for ${action.provider}.`);
  try {
    await readFile(configPath, 'utf8');
    return `preserved existing provider file ${configPath} (left untouched)`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
  }
  const deploy = plan.actions.find(other => other.workspace === action.workspace &&
    other.provider === action.provider && other.kind === 'deploy-framework');
  const owner = deploy ? `'${deploy.id}'` : 'deploy-framework';
  return `provider files for ${action.provider} in ${action.workspace} are owned by ${owner}; nothing written`;
}

async function verifyGuidedProvider(plan: SetupPlan, fresh: DiscoveryInventory, action: PlannedAction, reference: CredentialReference | undefined): Promise<string> {
  const executable = action.dependsOn.find(fact => fact.kind === 'tool')?.executable ?? action.provider;
  const tool = fresh.tools.find(entry => entry.executable === executable);
  if (!tool || tool.installed !== 'yes') {
    throw new Error(`Provider tool '${executable}' is not installed; install it and re-run discovery before verifying '${action.id}'.`);
  }
  const configPath = action.dependsOn.find(fact => fact.kind === 'path')?.path
    ?? configPathFor(plan, action.workspace, action.provider);
  let configNote = 'no config path recorded';
  if (configPath) {
    try {
      await readFile(configPath, 'utf8');
      configNote = `config present at ${configPath}`;
    } catch {
      configNote = `config missing at ${configPath}`;
    }
  }
  const version = tool.version ? `version ${tool.version}` : 'version unknown';
  // Hyphenated wording: receipt messages persist through the plan store,
  // whose redaction gate rejects `credential <value>` phrasing.
  const credential = reference ? `credential-ref ${reference.source}:${reference.name} readable at apply time` : 'no credential-reference recorded';
  return `verified ${action.provider} (${executable} installed, ${version}; ${configNote}; ${credential}; read-back only)`;
}

async function deployGuidedFramework(plan: SetupPlan, action: PlannedAction, frameworkRoot: string, signal: AbortSignal | undefined): Promise<string> {
  const intent = guidedAnswer(plan, action.workspace, 'intent', 'use');
  const framework = GUIDED_INTENT_FRAMEWORK[typeof intent === 'string' ? intent : 'code'] ?? 'sdlc';
  const args = [framework, '--provider', action.provider, ...(action.scope === 'user' ? ['--scope', 'user'] : [])];
  const deployed = await useHandler.execute({ cwd: action.workspace, args, rawArgs: args, frameworkRoot, dryRun: false, signal });
  if (deployed.exitCode !== 0) {
    throw new Error(`aiwg use ${framework} --provider ${action.provider} failed${deployed.message ? `: ${deployed.message}` : ` (exit ${deployed.exitCode})`}.`);
  }
  // Consume the aiwg.use.result.v1 verification for this provider and scope.
  const verification = await verifyProviderDeployment({
    projectRoot: action.workspace,
    frameworkRoot,
    provider: action.provider,
    scope: action.scope,
    requestedBundles: [framework],
  });
  const blocking = verification.findings.filter(finding => finding.severity === 'blocking');
  if (verification.outcome === 'failed' || blocking.length > 0) {
    throw new Error(`Deployment verification failed for ${action.provider}: ${blocking[0]?.message ?? verification.outcome}.`);
  }
  return `deployed ${framework} for ${action.provider} (verification: ${verification.outcome})`;
}

function defaultGuidedApplyIO(
  plan: SetupPlan,
  fresh: DiscoveryInventory,
  ctx: HandlerContext,
  projectDir: string,
  frameworkRoot: string,
  canPrompt: boolean,
): PlanApplyIO {
  return {
    ...defaultPlanReviewIO(),
    readEnv: name => process.env[name],
    // Headless apply can consume redirected stdin. Interactive apply uses the prompt below.
    ...(!canPrompt ? { readStdinCredential: async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
      return Buffer.concat(chunks).toString('utf8');
    } } : {}),
    readCredentialFile: async path => readPrivateValueFile(path, '--credential'),
    // stdin-at-apply prompts for the value without echoing it anywhere: the
    // label names the consumer only, and the value never reaches output.
    ...(canPrompt ? { promptCredential: async (label: string) => {
      const rl = createSecretPromptInterface();
      try {
        process.stdout.write(label);
        return await askString(rl, '', '', ctx.signal);
      } finally {
        rl.close();
      }
    } } : {}),
    now: () => new Date().toISOString(),
    save: async next => {
      await writeSetupPlan(projectDir, next);
    },
    owners: {
      configureJev: async ({ action, token, options }) => {
        if (options != null) validateJevOptions(options);
        const settings = (options ?? {}) as Record<string, PlanValue>;
        // Invoke the existing owner directly. spawnSync's input option is
        // rendered by NODE_DEBUG=child_process before the child can read it.
        const result = await setupJev({
          token,
          ...(typeof settings.region === 'string' ? { region: settings.region } : {}),
          ...(typeof settings.endpoint === 'string' ? { endpoint: settings.endpoint } : {}),
          verify: settings.verify === true,
          remove: settings.remove === true,
        }, { env: process.env, cwd: action.workspace });
        if (settings.verify === true && settings.remove !== true && result.verified !== true) {
          throw new Error('Jev verification incomplete.');
        }
      },
      configureWorkerDispatch: async ({ action }) => {
        const built = await buildSetupProjectPlan({ projectDir: action.workspace, workerDispatchChoice: 'enable' });
        const settings = guidedAnswer(plan, action.workspace, 'capabilities', 'worker-config');
        let next = built.next;
        if (settings && typeof settings === 'object' && !Array.isArray(settings)) {
          if (Object.keys(settings).some(key => !['clis', 'groups', 'admission', 'budgets'].includes(key))) throw new Error('Invalid worker settings.');
          next = { ...next, parallelism: { ...next.parallelism, ...settings } } as AiwgConfig;
        }
        if (validateParallelismConfig(next.parallelism).length) throw new Error('Invalid worker settings.');
        await writeAiwgConfig(action.workspace, next);
        const child = boundedSpawnSync(process.execPath, [join(frameworkRoot, 'bin', 'aiwg.mjs'),
          'doctor', '--probe-workers', '--qualify', '--yes', '--json'], 'long', {
          cwd: action.workspace, env: helperEnvironment(process.env, [...HELPER_ENV_ALLOWLIST,
            'AIWG_ROOT', 'AIWG_HOME', 'AIWG_CONFIG', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
            'AIWG_ARTIFACTS_PATH', 'AIWG_PROJECT_ARTIFACTS_PATH', 'AIWG_PROJECT_AIWG_DIR',
            'AIWG_PROJECT_MEMORY_HOME', 'NO_UPDATE_NOTIFIER', 'NO_COLOR', 'CI']), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1024 * 1024,
        });
        if (child.error || child.status !== 0) throw new Error('Worker qualification failed.');
        const report = JSON.parse(child.stdout);
        if (report.qualification?.status !== 'recorded' || !report.qualification?.results?.length || report.qualification.results.some((row: { status: string }) => row.status !== 'qualified')) throw new Error('Worker qualification incomplete.');
      },
      configureProvider: async ({ action, configPath }) =>
        writeGuidedProviderConfig(plan, action, configPath),
      verifyProvider: async ({ action }) =>
        verifyGuidedProvider(plan, fresh, action, credentialReferenceFor(plan, action.workspace, action.provider)),
      writeProjectConfig: async ({ action }) => writeGuidedProjectConfig(plan, action),
      deployFramework: async ({ action }) => deployGuidedFramework(plan, action, frameworkRoot, ctx.signal),
      registerProject: async ({ action }) => {
        const entry = await registerProjectMemory({ workspaceRoot: action.workspace });
        return `registered project '${entry.id}'`;
      },
      recordDecline: async ({ action }) => {
        const built = await buildSetupProjectPlan({ projectDir: action.workspace, workerDispatchChoice: 'decline' });
        await writeAiwgConfig(action.workspace, built.next);
        return `recorded worker-dispatch decline in ${getConfigPath(action.workspace)}`;
      },
    },
  };
}

async function loadGuidedPlan(projectDir: string, planId: string | undefined): Promise<{ plan: SetupPlan; fresh: DiscoveryInventory }> {
  const fresh = await discoverInventory({ workspaceRoot: projectDir });
  const workspaceRoot = fresh.projects.find(project => project.sources.includes('workspace'))?.root ?? projectDir;
  const id = planId ?? `setup-${workspaceSlug(workspaceRoot)}`;
  let plan: SetupPlan;
  try {
    plan = await readSetupPlan(projectDir, id);
  } catch {
    throw new AiwgError({
      code: 'ERR_SETUP_PLAN_NOT_FOUND',
      message: `No guided setup plan '${id}' for ${projectDir}.`,
      hint: 'Record one first with `aiwg setup --scope project|user` (or `aiwg init --scope ...`).',
      exitCode: EXIT_CODES.GENERAL,
    });
  }
  return { plan, fresh };
}

async function runGuidedReview(_ctx: HandlerContext, projectDir: string, planId: string | undefined, json: boolean): Promise<HandlerResult> {
  const { plan, fresh } = await loadGuidedPlan(projectDir, planId);
  // Review is read-only: findings come from revalidation plus filesystem
  // reads, and nothing here writes (not even receipts).
  const review = await reviewGuidedPlan(plan, fresh, defaultPlanReviewIO());
  if (json) return { exitCode: 0, rawOutput: true, message: JSON.stringify(review, null, 2) };
  return { exitCode: 0, message: renderHumanReview(review) };
}

async function runGuidedApply(
  ctx: HandlerContext,
  projectDir: string,
  planId: string | undefined,
  options: { yes: boolean; json: boolean; canPrompt: boolean; frameworkRoot: string },
): Promise<HandlerResult> {
  const { plan, fresh } = await loadGuidedPlan(projectDir, planId);
  // The existing --yes/confirmation gate and TTY rules: a write that can
  // never be confirmed is refused before any owner runs.
  if (!options.yes && !options.canPrompt) {
    throw new AiwgError({
      code: 'ERR_NON_INTERACTIVE_CONFIRMATION_REQUIRED',
      message: 'Refusing to apply the guided setup plan in a non-interactive context without --yes.',
      hint: 'Re-run with `aiwg setup --apply --yes` or use `--review`/`--dry-run` to preview only.',
      exitCode: EXIT_CODES.USAGE,
    });
  }
  if (!options.yes && options.canPrompt) {
    const rl = createPromptInterface();
    try {
      const confirmed = await askYesNo(rl, `Apply the guided setup plan '${plan.id}'? [y/N]: `, false, ctx.signal);
      if (!confirmed) return { exitCode: 0, message: 'Guided setup apply cancelled.' };
    } finally {
      rl.close();
    }
  }
  const { result } = await applyGuidedPlan(plan, fresh, defaultGuidedApplyIO(plan, fresh, ctx, projectDir, options.frameworkRoot, options.canPrompt));
  if (options.json) return { exitCode: result.exitCode, rawOutput: true, message: JSON.stringify(result, null, 2) };
  return { exitCode: result.exitCode, message: result.message };
}

export const setupHandler: CommandHandler = {
  id: 'setup',
  name: 'Setup',
  description: 'CLI helper for agent-led repository policy and tracker setup',
  category: 'project',
  aliases: [],

  async help(): Promise<HandlerResult> {
    return {
      exitCode: 0,
      rawOutput: true,
      message: `Usage: aiwg setup project [options]

Options:
  --target <dir>                  Project directory
  --scope project|user            Record guided plan only (no config writes)
  --force                         Recreate guided interview answers
  --workspace <root>              Observed workspace to configure (repeatable)
  --monorepo root|package         Monorepo target selection
  --package <root>                Observed package root (with --monorepo package)
  --scan-roots <dir>              Opt in to bounded discovery (repeatable)
  --intent code|docs|ops|mixed     Workspace usage intent
  --jev enable|decline|defer     Optional external decision service (default off)
  --region <r> --endpoint <url> --verify --remove --token-stdin  Existing Jev options
  --credential <provider>=stdin|file:PATH|store:NAME|env:NAME  Credential reference only
  --yes                           Confirm writes without prompting
  --dry-run                       Preview the setup plan
  --review                        Render the saved guided plan per workspace/provider (writes nothing)
  --apply                         Apply the saved guided plan through the existing owners
  --plan <id>                     Guided plan ID (default: setup plan for the target directory)
  --non-interactive               Disable prompts
  --json                          Emit the plan as JSON
  --primary <remote>              Primary repository remote
  --issue-tracker <remote>        Internal issue tracker remote
  --customer-issue-tracker <remote>  Customer issue tracker remote
  --ci <remote>                   CI remote
  --issue-provider <provider>     Internal tracker provider
  --customer-issue-provider <provider>  Customer tracker provider
  --delivery-mode <mode>          Delivery policy
  --default-branch <branch>        Default branch
  --require-ci-green <boolean>    Require passing CI
  --ci-timing <timing>            before-merge (default) or after-merge
  --auto-close-issues <boolean>   Close delivered issues
  --issue-comment-on-cycle <boolean>  Report issue cycles
  --force-push-policy <policy>    Force-push policy
  --require-signed-commits <boolean>  Require signed commits
  --committer-name <name>         Committer identity
  --committer-email <email>       Committer email
  --signing-format <format>       Signing format
  --signing-key <key>             Signing key
  --signing-enforce <commits|tags|all>  Signing enforcement
  --tracker-actor-login <login>   Internal tracker actor
  --tracker-actor-via <via>       Internal tracker access method
  --customer-tracker-actor-login <login>  Customer tracker actor
  --customer-tracker-actor-via <via>  Customer tracker access method
  --worker-dispatch <choice>      Worker dispatch policy
  --providers <ids>               Comma-separated provider IDs
`,
    };
  },

  async execute(ctx: HandlerContext): Promise<HandlerResult> {
    const [subcommand] = ctx.args;
    if (subcommand && subcommand !== 'project' && !subcommand.startsWith('--')) {
      return {
        exitCode: 1,
        message: `Unknown setup subcommand: ${subcommand}\n\nUsage: aiwg setup project [--yes] [--dry-run] [--target <dir>]`,
      };
    }

    const args = subcommand === 'project' ? ctx.args.slice(1) : ctx.args;
    let guidedFlags;
    try { guidedFlags = parseGuidedSetupFlags(args, 'setup'); }
    catch (error) {
      throw new AiwgError({ code: 'ERR_INVALID_VALUE', exitCode: EXIT_CODES.USAGE,
        message: error instanceof Error ? error.message : String(error) });
    }
    const options = parseSetupProjectOptions({ ...ctx, args });

    // #3062 review item 12: the one shared interactive decision (TTY, TERM,
    // CI, DEBIAN_FRONTEND) — this used to check only `process.stdin.isTTY &&
    // process.stdout.isTTY`, so a CI job with a pseudo-terminal could still
    // reach these prompts.
    const canPrompt = isInteractive(options.nonInteractive);

    // #3449 A4: operate on a saved guided plan. `--review` renders it
    // read-only; `--apply` executes it through the existing owners behind the
    // same --yes/confirmation gate as legacy writes. `--dry-run` on a guided
    // plan (no planning or policy flags) previews the same review and writes
    // nothing. `--review` and `--apply` together is a usage error.
    const wantsReview = boolFlag(args, '--review');
    const wantsApply = boolFlag(args, '--apply');
    if (wantsReview && wantsApply) {
      throw new AiwgError({
        code: 'ERR_USAGE_CONFLICTING_FLAGS',
        message: 'Cannot combine --review with --apply; use --review to preview or --apply to write.',
        exitCode: EXIT_CODES.USAGE,
      });
    }
    if (wantsReview || wantsApply || (options.dryRun && !guidedFlags.enabled && !hasLegacySetupPolicyFlags(args))) {
      let planId: string | undefined;
      try {
        planId = flagValue(args, '--plan');
      } catch (error) {
        if (error instanceof MissingFlagValueError) {
          throw new AiwgError({ code: 'ERR_USAGE_MISSING_FLAG_VALUE', message: `${error.message}.`, exitCode: EXIT_CODES.USAGE });
        }
        throw error;
      }
      // A bare `--dry-run` without a saved plan keeps its legacy preview
      // meaning; only an existing plan switches it to the guided review.
      if (!wantsReview && !wantsApply && options.dryRun) {
        try {
          return await runGuidedReview({ ...ctx, args }, options.projectDir, planId, options.json ?? false);
        } catch (error) {
          if (error instanceof AiwgError && error.code === 'ERR_SETUP_PLAN_NOT_FOUND') {
            // Fall through to the legacy setup preview below.
          } else throw error;
        }
      } else if (wantsReview || options.dryRun) {
        return runGuidedReview({ ...ctx, args }, options.projectDir, planId, options.json ?? false);
      } else {
        return runGuidedApply({ ...ctx, args }, options.projectDir, planId,
          { yes: options.yes ?? false, json: options.json ?? false, canPrompt, frameworkRoot: ctx.frameworkRoot });
      }
    }

    if (guidedFlags.enabled) {
      const target = flagValue(args, '--target');
      const projectDir = target ?? options.projectDir;
      let inputs;
      try { inputs = parseInitArgInputs(args); }
      catch (error) {
        throw new AiwgError({ code: 'ERR_INVALID_VALUE', exitCode: EXIT_CODES.USAGE,
          message: error instanceof Error ? error.message : String(error) });
      }
      const selected = (entries: Array<[string, PlanValue | undefined]>): PlanValue | undefined => {
        const present = entries.filter((entry): entry is [string, PlanValue] => entry[1] !== undefined);
        return present.length ? Object.fromEntries(present) : undefined;
      };
      const tracker = selected([
        ['primary', options.primary], ['issue_tracker', options.issueTracker], ['issue_provider', options.issueProvider],
        ['customer_issue_tracker', options.customerIssueTracker], ['customer_issue_provider', options.customerIssueProvider],
        ['ci', options.ci], ['tracker_actor_login', options.trackerActorLogin], ['tracker_actor_via', options.trackerActorVia],
        ['customer_tracker_actor_login', options.customerTrackerActorLogin], ['customer_tracker_actor_via', options.customerTrackerActorVia],
      ]);
      const delivery = selected([
        ['mode', options.deliveryMode], ['default_branch', options.defaultBranch], ['require_ci_green', options.requireCiGreen], ['ci_timing', options.ciTiming],
        ['auto_close_issues', options.autoCloseIssues], ['issue_comment_on_cycle', options.issueCommentOnCycle], ['force_push_policy', options.forcePushPolicy],
      ]);
      const signing = options.requireSignedCommits === false ? false : selected([
        ['required', options.requireSignedCommits], ['format', options.signingFormat], ['key', options.signingKey], ['enforce', options.signingEnforce],
      ]);
      const hasScripts = inputs.defaultScriptsArg !== undefined || inputs.customScriptsArg !== undefined || Object.keys(inputs.scriptPairs).length > 0;
      const remotes = detectGitRemotes(projectDir);
      const primary = options.primary ?? choosePrimary(remotes);
      return runGuidedSetup({ ...ctx, args }, guidedFlags, { providers: inputs.providersArg,
        workerDispatch: options.workerDispatchChoice, tracker, delivery, signing,
        team: options.forcePushPolicy === undefined ? undefined : options.forcePushPolicy === 'never' ? 'shared' : 'solo',
        ...(hasScripts ? { scripts: { defaultScripts: inputs.defaultScriptsArg ?? true,
          customScripts: inputs.customScriptsArg ?? Object.keys(inputs.scriptPairs).length > 0, scripts: inputs.scriptPairs } } : {}),
      }, canPrompt, projectDir, remotes.find(r => r.name === primary)?.provider === 'unknown',
      remotes.length ? { primary, issue_tracker: primary, ci: primary,
        ...(remotes.find(r => r.name === primary)?.provider !== 'unknown'
          ? { issue_provider: remotes.find(r => r.name === primary)!.provider } : {}) } : undefined);
    }

    // #3062 second review, finding 6: refuse before any child process runs
    // — `buildSetupProjectPlan()` below makes four `git` calls on its own,
    // and this exact refusal used to happen only after building (and
    // printing) the full plan. A write that can never be confirmed (no
    // `--yes`, no terminal, not a dry run) is known from `options` alone.
    if (!options.dryRun && !options.yes && !canPrompt) {
      throw new AiwgError({
        code: 'ERR_NON_INTERACTIVE_CONFIRMATION_REQUIRED',
        message: 'Refusing to write project setup in a non-interactive context without --yes.',
        hint: 'Re-run with `aiwg setup project --yes` or use `--dry-run` to preview only.',
        exitCode: EXIT_CODES.USAGE,
      });
    }

    let plan = await buildSetupProjectPlan(options);

    if (!options.yes && canPrompt) {
      const rl = createPromptInterface();
      try {
        // #3062 review item 10: every field already supplied by flag is
        // passed straight through so it is never re-asked — only genuinely
        // missing ones prompt.
        const prompted = await applyInteractivePrompts(plan, rl, ctx.signal, options);
        plan = await buildSetupProjectPlan({ ...options, ...prompted });
      } finally {
        rl.close();
      }
    }

    const primaryRemote = plan.remotes.find(r => r.name === plan.next.remotes?.primary);
    if (
      !options.dryRun &&
      primaryRemote?.provider === 'unknown' &&
      plan.issueProvider !== 'local' &&
      !options.issueProvider &&
      !canPrompt
    ) {
      throw new AiwgError({
        code: 'ERR_PROVIDER_CONFIRMATION_REQUIRED',
        message: `Remote '${primaryRemote.name}' could not be classified as Gitea or GitHub.`,
        hint: 'Re-run with --issue-provider gitea, --issue-provider github, or --issue-provider local.',
        exitCode: EXIT_CODES.CONFIG,
      });
    }

    // #3050: non-interactive/--yes/CI/dry-run runs never prompt — the
    // question above already applied a choice when it was asked (which
    // clears `shouldOffer` on the rebuilt plan), so `shouldOffer` is only
    // ever still true here when nothing asked. In `--json` mode the offer
    // is structured data on the JSON object, never a separate
    // human-readable line — a stray print after the JSON would make
    // `setup project --json` unparseable (review item 6).
    // #3062: an explicit `--worker-dispatch` argument clears `shouldOffer`
    // the same way an answered prompt does, so `applied_choice` (alongside
    // the top-level `dry_run` flag) is how `--json --dry-run` reports what
    // the argument would have written — `previewBlocks()` deliberately
    // excludes `parallelism`/`setup` (an unrelated, pre-existing contract),
    // so this field carries that information instead of widening it.
    if (options.json) {
      console.log(JSON.stringify({
        project_dir: plan.projectDir,
        config_path: plan.configPath,
        dry_run: options.dryRun,
        issue_provider: plan.issueProvider,
        warnings: plan.warnings,
        config: previewBlocks(plan.next),
        worker_dispatch_offer: plan.workerDispatchOffer.shouldOffer
          ? { should_offer: true, detected: plan.workerDispatchOffer.detected,
              hint: workerDispatchOfferHintWithArg(plan.workerDispatchOffer.detected) }
          : { should_offer: false, ...(options.workerDispatchChoice ? { applied_choice: options.workerDispatchChoice } : {}) },
      }, null, 2));
    } else {
      printPlan(plan);
      if (options.workerDispatchChoice === 'enable') ui.info('Next: aiwg doctor --probe-workers --qualify.');
      if (plan.workerDispatchOffer.shouldOffer) {
        ui.info(workerDispatchOfferHintWithArg(plan.workerDispatchOffer.detected));
      }
    }

    if (options.dryRun) return { exitCode: 0 };

    // The `!options.yes && !canPrompt` refusal above (review finding 6)
    // already covers this exact condition before any git call ran.

    if (!options.yes && canPrompt) {
      const rl = createPromptInterface();
      try {
        const write = await askYesNo(rl, 'Write this .aiwg/aiwg.config update? [y/N]: ', false, ctx.signal);
        if (!write) return { exitCode: 0, message: 'Project setup cancelled.' };
      } finally {
        rl.close();
      }
    }

    await writeAiwgConfig(plan.projectDir, plan.next);
    ui.success(`Updated ${plan.configPath}`);
    return { exitCode: 0 };
  },
};
