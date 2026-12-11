// Canonical inputs, not timestamp-bearing provider output. Resolution stays with owning helpers.
import fs from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { getConfigPath, getProjectDir, readAiwgConfigCandidate } from '../config/aiwg-config.js';
import { projectAiwgPath } from '../config/project-artifacts.js';
import { frameworkRegistryId } from '../config/framework-aliases.js';
import { canonicalDesktopProviderId } from '../providers/devin-compat.mjs';
import { getPackagesFilePath } from '../packages/package-registry.js';
import { getFrameworkRoot, loadConfig } from '../channel/manager.mjs';
import { detectInstallMode } from '../update/service.mjs';
import { loadHitlLayers } from '../policy/hitl-config.js';
import { hitlDigest } from '../policy/hitl.js';
import { contentTreeDigest, deploymentSourceDigest } from './deployment-source-digest.js';
import { resolveActiveProvider } from './provider-resolution.js';
import { discoverProjectLocalBundles } from '../extensions/project-local-discovery.js';
import { resolveProjectLocalSearchRoots, PROJECT_LOCAL_SCAN_DIRS } from '../extensions/project-local-paths.js';
import { withInstalledSelection, permitsBundleDeployment } from '../config/installed-selection.js';
import { detectScope, USER_SCOPE_PATHS } from './scope-resolver.js';
import { includedBundleIds, resolveWorkspaceSignalPlan } from './workspace-signals.js';
import { bundleProviders } from './handlers/bundle-reconciliation.js';
import { bundleCopyArgs } from './handlers/bundle-deployment-mode.js';
import { frameworkAdditiveBundles } from './handlers/use-additive-bundles.js';
import { executeCopySelection } from './handlers/use-copy-selection.js';
import { USE_FLAGS_WITH_VALUES, USE_BOOLEAN_FLAGS, VALID_FRAMEWORKS, configuredGlobalProviders,
  resolveProjectLocalProviderAdapter, resolveBuiltInProviderForUse, resolveRequiredAddonActivationOrder,
  isValidAddon, addonPath, resolveAddonFolderName } from './handlers/use.js';
import type { HandlerContext } from './handlers/types.js';

export type DeploymentCommand = 'use' | 'refresh' | 'update';
const aliases: Record<string, string> = { '--platform': '--provider', '--prefix': '--target',
  '--copy-standard-skills': '--copy-all', '-v': '--verbose', '-q': '--quiet', '-y': '--yes' };
const canonicalBundle = (name: string) => frameworkRegistryId(resolveAddonFolderName(name));
const presentation = new Set(['--dry-run', '--json', '--verbose', '--quiet']);

/** Do not resolve credentials here: only source names/paths enter the descriptor. */
export function normalizeDeploymentFlags(args: string[]) {
  const valueFlags = new Set([...USE_FLAGS_WITH_VALUES, '--frameworks', '--channel', '--manager', '--version',
    '--resource-token-env', '--resource-token-file', '--resource-token-store']);
  const booleanFlags = new Set([...USE_BOOLEAN_FLAGS, '--all', '--skip-check', '--skip-update', '--packages-only',
    '--offline', '--prune-other-providers', '--prune-tracked', '--restore-hooks', '--resource-token-stdin', '--resource-token-interactive']);

  const flags: Record<string, string | boolean> = {};
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const original = args[i];
    if (!original.startsWith('-')) { positionals.push(original); continue; }
    const [raw, inline] = original.split(/=(.*)/s);
    if (inline !== undefined && !raw.startsWith('--resource-token-')) throw new Error(`${raw} requires a separate flag value`);
    const flag = aliases[raw] ?? raw;
    if (Object.hasOwn(flags, flag)) throw new Error(`Duplicate deployment option: ${flag}`);
    if (valueFlags.has(raw)) {
      const value = inline ?? args[++i];
      if (!value || value.startsWith('-')) throw new Error(`${raw} requires one value`);
      flags[flag] = value;
    } else if (raw === '--copy') {
      flags[flag] = args[i + 1] && !args[i + 1].startsWith('-') ? args[++i] : true;
    } else if (booleanFlags.has(raw) && inline === undefined) flags[flag] = true;
    else throw new Error(`Unknown deployment option: ${raw}`);
  }
  return { flags, positionals };
}

async function readJson(file: string): Promise<any | null> {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
}

async function resolvedTarget(file: string): Promise<string> {
  try { return await fs.realpath(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const parent = path.dirname(file);
    if (parent === file) throw error;
    return path.join(await resolvedTarget(parent), path.basename(file));
  }
}

async function useOperations(ctx: HandlerContext, root: string): Promise<unknown[]> {
  const operations: unknown[] = [];
  const copied = await executeCopySelection(ctx, async next => {
    operations.push(...await useOperations(next, root)); return { exitCode: 0 };
  });
  if (copied) { if (copied.exitCode) throw new Error(copied.message); return operations; }
  const { flags, positionals } = normalizeDeploymentFlags(ctx.args);
  const project = path.resolve(getProjectDir(ctx, ctx.args));
  const config = await readAiwgConfigCandidate(project);
  const requested = positionals[0] ?? (flags['--profile'] ? 'all' : undefined);
  const providers = await Promise.all(configuredGlobalProviders(ctx.args, config).map(async provider => {
    const local = await resolveProjectLocalProviderAdapter(project, provider);
    return { requested: provider, concrete: local.requestedProvider ? local.provider : resolveBuiltInProviderForUse(local.provider).provider };
  }));
  if (requested === 'cockpit') return [{ operation: 'install-cockpit', home: process.env.AIWG_COCKPIT_HOME
    ?? path.join(homedir(), '.aiwg/cockpit/package'), package: '@aiwg/cockpit', version: (await readJson(path.join(root, 'package.json')))?.version }];
  if (flags['--declare']) return [{ operation: 'declare-bundle', bundle: frameworkRegistryId(requested!), providers }];
  if (!requested) {
    for (const name of Object.keys(config?.installed ?? {}).sort()) operations.push(...await useOperations({ ...ctx, args: [name, ...ctx.args] }, root));
    return operations;
  }
  let bundles = [canonicalBundle(requested)];
  const workspaceProfile = requested === 'all' && !ctx.args.includes('all') && !flags['--no-workspace-signals'];
  if (workspaceProfile) {
    const plan = await resolveWorkspaceSignalPlan(project, { requestedTarget: 'all', profile: flags['--profile'] as string | undefined });
    bundles = ['framework', 'addon', 'extension'].flatMap(type => includedBundleIds(plan, type as 'framework').map(frameworkRegistryId));
  }
  const framework = VALID_FRAMEWORKS.some(name => canonicalBundle(name) === canonicalBundle(requested));
  const local = await discoverProjectLocalBundles(project);
  for (const provider of providers) {
    const additive = workspaceProfile || !framework ? { addons: [], extensions: [] }
      : await frameworkAdditiveBundles(root, provider.concrete, !!flags['--no-utils'], !flags['--copy-all'], requested);
    const dependencies: string[] = [];
    for (const bundle of bundles) if (await isValidAddon(root, bundle)) {
      dependencies.push(...await resolveRequiredAddonActivationOrder(root, bundle));
    }
    // Profile selection must be explicit or deterministic before the grant.
    const profiles: Record<string, string> = {};
    for (const bundle of workspaceProfile ? [] : bundles) {
      const manifest = await readJson(path.join(addonPath(root, bundle), 'manifest.json'));
      if (manifest?.memory?.topology && manifest.templates?.length > 1) {
        const profile = String(flags['--profile'] ?? 'generic');
        if (!manifest.templates.some((item: string) => item.replace(/\.md$/, '') === profile)) throw new Error(`Unknown addon profile: ${profile}`);
        profiles[bundle] = profile;
      }
    }
    operations.push({ operation: 'deploy-bundles', provider, bundles, dependencies, additive, profiles,
      copy: !!flags['--copy-all'], scope: flags['--global'] || flags['--user'] ? 'user' : detectScope(ctx.args),
      hooks: !flags['--no-hooks'], crossProviderHooks: !!flags['--enable-cross-provider-hooks'],
      localBundles: flags['--no-project-local'] ? [] : local.bundles.filter(bundle => bundle.type !== 'provider'
        && (bundle.id === requested || permitsBundleDeployment(project, bundle.id, provider.concrete)))
        .map(bundle => ({ id: bundle.id, type: bundle.type, path: bundle.artifactPath })).sort((a, b) => a.id.localeCompare(b.id)),
      ciHooks: !!flags['--ci-hooks-enabled'], context: !flags['--no-context-files'] });
  }
  return operations;
}

export async function buildDeploymentIntent(command: DeploymentCommand, ctx: HandlerContext) {
  const { flags, positionals } = normalizeDeploymentFlags(ctx.args);
  if (command !== 'use' && flags['--target']) throw new Error(`${command} does not accept --target; select the working directory instead`);
  if (command === 'refresh' && ctx.args.includes('--platform')) throw new Error('refresh requires --provider NAME');
  const target = await resolvedTarget(path.resolve(getProjectDir(ctx, ctx.args)));
  const root = path.resolve(command === 'refresh' ? await getFrameworkRoot({ createIfMissing: false }) : ctx.frameworkRoot || await getFrameworkRoot({ createIfMissing: false }));
  const config = await readAiwgConfigCandidate(target);
  let operations: unknown[];
  let installation: unknown = null;
  if (command === 'use') operations = await useOperations(ctx, root);
  else {
    const channelConfig = await loadConfig({ createIfMissing: false });
    const detected = await detectInstallMode({ config: channelConfig, createIfMissing: false });
    const manager = detected.identity?.managerExecutable ?? null;
    if (flags['--manager'] && path.resolve(String(flags['--manager'])) !== manager) throw new Error('deployment-manager-mismatch');
    if (flags['--manager']) flags['--manager'] = manager!;
    const channel = flags['--channel'] === 'latest' ? 'stable' : flags['--channel'] ?? detected.identity?.channel ?? channelConfig.channel ?? 'stable';
    if (flags['--channel']) flags['--channel'] = channel;
    installation = { mode: detected.mode, manager, channel, offline: !!flags['--offline'],
      requestedVersion: flags['--version'] ?? (channel === 'next' || channel === 'nightly' ? channel : 'latest'),
      futurePackageBytes: 'unknown until update', update: !(flags['--packages-only'] || flags['--skip-check'] || flags['--skip-update']) };
    const requestedProvider = typeof flags['--provider'] === 'string'
      ? command === 'refresh' ? canonicalDesktopProviderId(flags['--provider']) : flags['--provider'] : undefined;
    if (command === 'refresh') {
      const resolution = await resolveActiveProvider({ cwd: target, explicitProvider: requestedProvider, detectProcess: true });
      if (!resolution.provider) throw new Error(`Provider detection ambiguous: ${resolution.reason}`);
      flags['--provider'] = requestedProvider ?? resolution.provider;
    }
    const control = await readJson(getConfigPath(target));
    const legacySelection = command === 'update' && !Object.hasOwn(control ?? {}, 'installed');
    const legacy = legacySelection
      ? await readJson(projectAiwgPath(target, 'frameworks/registry.json')) : null;
    const installed = config?.installed ?? {};
    const names = flags['--all'] && command === 'update' ? ['all']
      : legacySelection ? (legacy?.frameworks ?? []).map((item: { id: string }) => item.id) : Object.keys(installed).sort();
    const subset = typeof flags['--frameworks'] === 'string' ? flags['--frameworks'].split(',').map(item => item.trim()) : null;
    operations = [];
    if (!flags['--packages-only']) for (const name of names) {
      if (subset && !subset.includes('all') && !subset.includes(name)) continue;
      const unscoped = name === 'all' && command === 'update' && flags['--all'] || legacySelection;
      const providers = unscoped
        ? configuredGlobalProviders(requestedProvider ? ['--provider', requestedProvider] : [], config)
        : bundleProviders(installed, name, requestedProvider);
      for (const provider of providers) {
        const plan = () => useOperations({ ...ctx, args: [name, '--provider', provider,
          '--target', target, ...(unscoped ? [] : bundleCopyArgs(installed, name, provider)), ...(flags['--force'] ? ['--force'] : [])] }, root);
        operations.push(...await (unscoped ? plan() : withInstalledSelection(target, installed, plan)));
      }
    }
  }
  const layers = await loadHitlLayers(target);
  const resolvedProviders = command === 'use'
    ? [...new Set(await Promise.all(configuredGlobalProviders(ctx.args, config).map(async requested => {
      const local = await resolveProjectLocalProviderAdapter(target, requested);
      return local.requestedProvider ? local.provider : resolveBuiltInProviderForUse(local.provider).provider;
    })))] : flags['--provider'] ?? null;
  if (flags['--target']) flags['--target'] = target;
  const normalizedFlags = Object.fromEntries(Object.entries(flags).filter(([key]) => !presentation.has(key)).sort(([a], [b]) => a.localeCompare(b)));
  // Source and config changes invalidate an existing grant without exposing file contents.
  const descriptor = { command, args: { positionals: positionals.map(canonicalBundle), flags: normalizedFlags },
    target, providers: resolvedProviders,
    source: { root, digest: deploymentSourceDigest(root) }, configDigest: configInputDigest(target),
    governingConfigs: layers.layers.map(layer => ({ path: layer.source, digest: configInputDigest(path.dirname(path.dirname(layer.source))) })),
    localSources: resolveProjectLocalSearchRoots(target).map(local => ({ ...local, digest: contentTreeDigest(local.rootPath, PROJECT_LOCAL_SCAN_DIRS) })),
    userDestinations: { home: homedir(), paths: USER_SCOPE_PATHS },
    invocationConfigDigest: configInputDigest(ctx.cwd),
    ...(command === 'refresh' ? { remotePackageRegistryDigest: contentTreeDigest('/', [getPackagesFilePath()]) } : {}),
    defaultCredentialSelector: process.env.AIWG_RESOURCE_TOKEN_FILE
      ? { kind: 'file', name: 'AIWG_RESOURCE_TOKEN_FILE', file: path.resolve(process.env.AIWG_RESOURCE_TOKEN_FILE) }
      : { kind: 'environment-or-platform-store', name: 'AIWG_RESOURCE_TOKEN' },
    installedVersion: (await readJson(path.join(root, 'package.json')))?.version ?? 'unknown', installation, operations };
  return { descriptor, inputDigest: hitlDigest(descriptor), target, root };
}

function configInputDigest(project: string): string {
  return contentTreeDigest('/', [getConfigPath(project), projectAiwgPath(project, 'aiwg.config')]);
}
