/** Explicit operator approval of the installed direct CLI baseline (decision 17). */
import fs from 'node:fs/promises';
import path from 'node:path';
import { delimiter } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { parse } from 'acorn';
import { importImpl, resolveImpl } from '../_resolve-impl.mjs';
import { checkCursorWorkerAuth } from './cursor-worker-auth.mjs';
import { detectWorkerIsolation, probeWorkerNativeSandbox, workerNeedsNativeNamespaces, nativeSandboxProbeMessage } from '../ralph-external/lib/worker-isolation.mjs';

import { checkCodexWorkerSandbox } from './codex-worker-sandbox-probe.mjs';
import { probeInstalledRoleHooks, qualifyRoleHookControls } from './worker-role-probe.mjs';
export { checkCodexWorkerSandbox } from './codex-worker-sandbox-probe.mjs';
const { normalizeCodexSandboxSettings } = await importImpl(import.meta.url, 'config/codex-worker-sandbox.mjs');
const { workerRoleControlMappings } = await importImpl(import.meta.url, 'models/worker-role-controls.mjs');

const digest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const accountScopeNotice = 'Account approval is bound only to the configured accountScope label (default: local-account), not the native CLI login. Account switches are not detected. After switching accounts, change parallelism.clis.<cli>.accountScope, refresh model discovery, and requalify before dispatch.';

/** Which dispatch path a sandbox launch check governs: the systemd-unit
 * launcher, never Tier 0 direct shell handoff from the conductor. */
export const LAUNCHER_SANDBOX_SCOPE = 'systemd-launcher';

/** Report launch-path compatibility without inference or installation-store changes. */
export async function checkWorkerSandboxLaunches({ projectDir, config, registry, cli,
  detectIsolation = detectWorkerIsolation, probeNativeSandbox = probeWorkerNativeSandbox }) {
  const checks = [];
  let isolation;
  for (const [groupId, group] of Object.entries(config?.parallelism?.groups ?? {})) {
    for (const cliId of new Set(group.members.filter(member => member.enabled !== false
      && (!cli || member.cli === cli)).map(member => member.cli))) {
      if (config.parallelism.clis?.[cliId]?.enabled === false) continue;
      const [namespace, id] = (config.parallelism.clis?.[cliId]?.adapter ?? `providers:${cliId}`).split(':');
      const provider = registry.providers[id];
      const adapter = namespace === 'providers' ? provider?.workerAdapter ?? provider?.workerHealthAdapter
        : registry.workerAdapters?.[id];
      const permissions = group.execution ?? {};
      if (!workerNeedsNativeNamespaces(adapter, permissions)) continue;
      const mode = permissions.launchMode ?? 'systemd-unit';
      const check = { cli: cliId, group: groupId, isolation: mode, scope: LAUNCHER_SANDBOX_SCOPE, status: 'skipped', diagnostics: [] };
      if (mode === 'native-sandbox') {
        check.reason = 'Policy selects the native CLI sandbox; no systemd unit is used';
      } else {
        isolation ??= detectIsolation();
        if (isolation.mode !== 'systemd-unit') check.reason = isolation.reason;
        else {
          const profileRef = config.parallelism.clis?.[cliId]?.invocationProfile ?? 'direct-shell';
          const envNames = adapter.invocationProfiles?.[profileRef]?.envAllowlist ?? ['PATH', 'HOME'];
          const probe = await probeNativeSandbox({ adapter, cwd: projectDir, envNames,
            env: Object.fromEntries(envNames.filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]])) });
          check.probe = probe;
          check.status = probe.ok ? 'passed' : 'blocked';
          if (!probe.ok) check.diagnostics.push({ code: probe.code, pointer: `/parallelism/groups/${groupId}/execution/launchMode`,
            message: nativeSandboxProbeMessage(probe) });
        }
      }
      checks.push(check);
    }
  }
  return checks;
}

async function executablePath(executable) {
  if (path.isAbsolute(executable)) return fs.realpath(executable);
  for (const directory of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const filename = path.resolve(directory, executable);
    try { await fs.access(filename, 1); return await fs.realpath(filename); } catch { /* Next PATH entry. */ }
  }
  throw new Error(`Executable is unavailable: ${executable}`);
}

/** Only the shipped package selects driver modules; project config cannot supply code. */
export async function installedDriver(packageRoot, adapter) {
  const { normalizeProviderDefinitionId } = await importImpl(import.meta.url, 'providers/provider-definitions.js');
  const id = normalizeProviderDefinitionId(adapter.provider);
  if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Error('Unsupported bundled worker driver');
  const modulePath = `tools/ralph-external/lib/${id}-adapter.mjs`;
  const filename = path.join(packageRoot, modulePath);
  const pkg = JSON.parse(await fs.readFile(path.join(packageRoot, 'package.json'), 'utf8'));
  const source = await fs.readFile(filename);
  adapter.adapterVersion = pkg.version;
  adapter.runtimeDriver = `installed:${adapter.id}`;
  const modules = [{ reference: adapter.runtimeDriver, packageRoot, packageName: pkg.name,
    packageVersion: pkg.version, modulePath, interfaceVersion: 1, sha256: digest(source),
    adapterIds: [adapter.id], platforms: ['linux'] }];
  // Bind the bundled driver's local dependency closure, including shared owners.
  const runtimeFiles = new Set();
  async function visit(file, commonJS = false) {
    file = await fs.realpath(file);
    if (runtimeFiles.has(file)) return;
    if (!file.startsWith(`${packageRoot}${path.sep}`)) throw new Error('Worker dependency escapes installed package');
    runtimeFiles.add(file);
    if (file.endsWith('.json')) return;
    const source = await fs.readFile(file, 'utf8');
    const text = file.endsWith('.ts') ? stripTypeScriptTypes(source) : source;
    // Parse executable imports only: JSDoc import() type references in .mjs
    // point at TS source projections, not installed runtime dependencies.
    const nodes = [parse(text, { ecmaVersion: 'latest', sourceType: commonJS ? 'script' : 'module' })];
    while (nodes.length) {
      const node = nodes.pop();
      if (['ImportDeclaration', 'ImportExpression', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type)
        && typeof node.source?.value === 'string' && /^\..*\.(?:mjs|js)$/.test(node.source.value)) {
        await visit(path.resolve(path.dirname(file), node.source.value));
      }
      // Package-local semver uses extensionless CommonJS imports.
      if (commonJS && node.type === 'CallExpression' && node.callee.name === 'require'
        && typeof node.arguments[0]?.value === 'string' && node.arguments[0].value.startsWith('.')) {
        await visit(createRequire(file).resolve(node.arguments[0].value), true);
      }
      for (const child of Object.values(node)) {
        if (Array.isArray(child)) nodes.push(...child.filter(value => value && typeof value.type === 'string'));
        else if (child && typeof child === 'object' && typeof child.type === 'string') nodes.push(child);
      }
    }
  }
  await visit(filename);
  if (id === 'antigravity') {
    const helper = resolveImpl(pathToFileURL(filename).href, 'models/antigravity-worker-model.js');
    await visit(helper);
    // A hoisted dependency is outside the installed package's trust boundary.
    const resolve = createRequire(helper).resolve;
    const semver = await fs.realpath(resolve('semver'));
    if (semver.startsWith(`${packageRoot}${path.sep}`)) {
      await visit(resolve('semver/package.json'));
      await visit(semver, true);
    }
  }
  if (id === 'codex') await visit(resolveImpl(pathToFileURL(filename).href, 'config/codex-worker-sandbox.mjs'));
  if (['codex', 'claude'].includes(id)) await visit(resolveImpl(pathToFileURL(filename).href, 'models/worker-role-controls.mjs'));
  // Muse's renderer has no dynamic import, but qualification must still pin the mapping bytes.
  if (id === 'muse') await visit(path.join(packageRoot, 'dist/src/models/worker-role-controls.mjs'));
  // Unreviewed CLI versions cannot launch a role. Avoid binding unused role
  // dependencies into their ordinary baseline (and every bounded store row).
  if (['claude', 'codex', 'muse'].includes(id)
    && Object.values(adapter.invocationProfiles ?? {}).some(profile => profile.controls.audit?.support === 'external')) {
    for (const file of ['tools/ralph-external/lib/worker-role-hook.mjs', 'tools/cli/worker-role-probe.mjs', 'tools/cli/worker-role-probe-hook.mjs', 'tools/ralph-external/lib/worker-role-boundary.mjs', 'tools/ralph-external/lib/worker-role-grants.mjs', 'tools/ralph-external/lib/worker-role-exec.mjs', 'tools/ralph-external/lib/worker-role-channel.mjs',
    'tools/ralph-external/lib/worker-role-network-policy.mjs',
    'tools/ralph-external/lib/worker-role-proxy.mjs',
    'tools/ralph-external/lib/worker-role-network-launch.mjs',
    'tools/ralph-external/lib/worker-role-lifecycle.mjs',
    'tools/ralph-external/lib/worker-role-signals.mjs', 'tools/ralph-external/lib/verification-bwrap.mjs', 'tools/ralph-external/lib/verification-backend.mjs', 'tools/ralph-external/lib/verification-isolation.mjs',
      'dist/src/roles/launch.js', 'dist/src/roles/tool-hook.js', 'dist/src/roles/worker.js', 'dist/src/models/worker-invocation-policy.js']) await visit(path.join(packageRoot, file));
  }
  return { modules, runtimeFiles: [...runtimeFiles] };
}

/** Exercise the installed renderer with synthetic input; no files or workers are created. */
export async function checkWorkerInvocationBuilds({ projectDir, config, policy, cli, driver, observations }) {
  const { buildWorkerInvocationTransport, resolveWorkerEffectiveHealth, workerInvocationDiagnostic,
    WorkerQualifiedWorkspaceError } = await importImpl(import.meta.url, 'serve/worker-invocation.js');
  const { workerModelKey, assertWorkerRoleEffort, WorkerPolicyError } = await importImpl(import.meta.url, 'models/provider-policy.js');
  const checks = [];
  const workdir = await fs.realpath(projectDir);
  const { adapter, installation, cliVersion = installation.cliVersion } = driver.qualification;
  const antigravityModel = adapter.provider === 'antigravity'
    ? (await importImpl(import.meta.url, 'models/antigravity-worker-model.js')).antigravityWorkerModel : null;
  const profileRef = installation.profile;
  for (const [groupId, group] of Object.entries(config.parallelism.groups ?? {})) {
    for (const member of group.members) {
      if (member.cli !== cli || member.enabled === false || config.parallelism.clis?.[cli]?.enabled === false) continue;
      const row = observations?.models.find(row => row.id === member.model);
      if (!row?.worker) continue; // Missing observations are reported separately by qualification.
      for (const role of member.roles) {
        const effort = row.worker.effortSupport === 'not-applicable' ? null : policy?.roleGuidance?.[role]?.initialEffort ?? null;
        const check = { cli, group: groupId, member: member.id, role, model: member.model, effort, workdir, status: 'passed', diagnostics: [] };
        try {
          assertWorkerRoleEffort(policy, role, row.worker.effortSupport === 'explicit');
          if (workdir !== await fs.realpath(driver.qualification.installation.cwd)) {
            throw new WorkerQualifiedWorkspaceError(projectDir, await fs.realpath(driver.qualification.installation.cwd), workdir);
          }
          if (antigravityModel && (member.model !== row.apiModelId
            || antigravityModel(member.model, effort, cliVersion, row.llmProvider) !== member.model)) {
            throw new WorkerPolicyError('OG_MODEL_UNAPPROVED',
              'Antigravity requires a supported Gemini model matching the observed ID and requested effort');
          }
          const selected = { group: groupId, member: member.id, cli, model: row.apiModelId, inferenceProvider: row.llmProvider,
            family: row.worker.family, effort: { support: effort === null ? 'not-applicable' : 'explicit', value: effort },
            profileRef, qualificationDigest: adapter.qualification.fixtureDigest };
          const limits = { tokens: 50000, costUsd: null, wallSeconds: 900, maxAttempts: 3 };
          const health = resolveWorkerEffectiveHealth(config.parallelism.health, { role, effort,
            modelKey: workerModelKey(row.llmProvider, row.apiModelId), profileRef, wallSeconds: limits.wallSeconds,
            stepEnforcement: config.parallelism.health?.requireStepCap
              ? adapter.invocationProfiles[profileRef].controls.stepCap.support : 'unavailable' });
          await buildWorkerInvocationTransport(driver, { selected, permissions: group.execution ?? {}, cwd: workdir,
            briefPath: path.join(workdir, '.worker-probe', 'brief.txt'), brief: 'Check worker invocation.',
            finalPath: path.join(workdir, '.worker-probe', 'result.json'), limits, health });
        } catch (error) {
          check.status = 'blocked';
          check.diagnostics.push(workerInvocationDiagnostic(error, '/invocation/buildInvocation', 'OG_ADAPTER_UNQUALIFIED'));
        }
        checks.push(check);
      }
    }
  }
  return checks;
}

/** Recheck existing approval through the same installation owner as models resolve. */
export async function checkRecordedWorkerInvocationBuilds({ projectDir, config, registry, workers }) {
  const host = await importImpl(import.meta.url, 'models/worker-installation.mjs');
  const { ConfigLoader } = await importImpl(import.meta.url, 'models/config-loader.js');
  const { workerInvocationDiagnostic } = await importImpl(import.meta.url, 'serve/worker-invocation.js');
  const { WorkerPolicyError } = await importImpl(import.meta.url, 'models/provider-policy.js');
  const policy = (await new ConfigLoader(projectDir).load(config.parallelism)).defaults.workerSelection;
  // No approval yet: the version-only finding remains an installation result.
  const store = path.join(process.env.AIWG_CONFIG || path.join(homedir(), '.config/aiwg'), 'worker-installations.json');
  if (!await fs.access(store).then(() => true, () => false)) return [];
  try {
    const loaded = await host.loadRecordedWorkerInstallations({ registry, cwd: projectDir, policy, parallelism: config.parallelism });
    const checks = [];
    for (const worker of workers.filter(worker => worker.ready)) {
      if (!loaded.drivers[worker.cli]) {
        checks.push({ cli: worker.cli, workdir: projectDir, status: 'blocked', diagnostics: [workerInvocationDiagnostic(
          new WorkerPolicyError('OG_ADAPTER_UNQUALIFIED', 'Trusted installation qualification is required', {
            rejections: [{ registration: null, reason: loaded.qualificationFailures?.[worker.cli] ?? 'no-records' }],
          }), `/parallelism/clis/${worker.cli}`)] });
        continue;
      }
      checks.push(...await checkWorkerInvocationBuilds({ projectDir, config, policy, cli: worker.cli,
        driver: loaded.drivers[worker.cli], observations: loaded.observations[worker.cli] }));
    }
    return checks;
  } catch (error) {
    return workers.filter(worker => worker.ready).map(worker => ({ cli: worker.cli, workdir: projectDir, status: 'blocked',
      diagnostics: [workerInvocationDiagnostic(error, `/parallelism/clis/${worker.cli}`, 'OG_ADAPTER_UNQUALIFIED')] }));
  }
}

/** Factory has no offline entitlement probe; name local blockers without reading credentials. */
async function factoryQualificationBlockers(targets, config, registry, observations) {
  const results = [];
  for (const target of targets) {
    if (config.parallelism.clis?.[target.cli]?.localModels) continue;
    const [namespace, id] = (config.parallelism.clis?.[target.cli]?.adapter ?? `providers:${target.cli}`).split(':');
    const adapter = namespace === 'providers'
      ? registry.providers[id]?.workerAdapter ?? registry.providers[id]?.workerHealthAdapter : registry.workerAdapters?.[id];
    if (adapter?.provider !== 'factory') continue;
    let message;
    if (!target.models.length) {
      message = 'No Factory worker model is configured; configure a Factory plan or BYOK custom model, then add its exact model ID to an enabled parallelism.groups member.';
    } else {
      let observed;
      if (target.models.some(member => member.model.startsWith('custom:'))) {
        const { discoverFactoryModels } = await importImpl(import.meta.url, 'models/factory-models.js');
        observed = await discoverFactoryModels({ command: target.executable, cliId: target.cli,
          runtimeVersion: target.version, accountBinding: target.accountScope });
        observations.set(target.cli, observed);
      } else try {
        const cache = JSON.parse(await fs.readFile(path.join(homedir(), '.cache/aiwg/model-catalog.v1.json'), 'utf8'));
        observed = cache.discovery?.instances?.[target.cli] ?? cache.discovery?.providers?.factory;
      } catch { /* No current model observations; do not infer account entitlement. */ }
      const missing = [...new Set(target.models.map(member => member.model))].filter(model =>
        !observed?.models?.some(entry => entry.id === model && entry.apiModelId === model && entry.llmProvider
          && entry.worker?.runtimeVersion === target.version && entry.worker?.accountScope === target.accountScope));
      if (missing.length) message = `No exact current Factory model observations for ${missing.join(', ')}. Configure a Factory plan or BYOK custom model for this CLI version and accountScope. BYOK custom models are discovered from ~/.factory/settings.json; built-in plan models have no non-interactive model-list command.`;
    }
    if (message) results.push({ cli: target.cli, status: 'failed',
      message: `${message} Account/plan availability is not checked offline.` });
  }
  return results;
}

export async function qualifyProbedWorkers({ projectDir, packageRoot, config, registry, section,
  yes = false, dryRun = false, cli, detectIsolation, probeNativeSandbox, liveRoleHooks = false }) {
  const host = await importImpl(import.meta.url, 'models/worker-installation.mjs');
  const { WORKER_OPERATOR_APPROVAL } = await importImpl(import.meta.url, 'models/provider-policy.js');
  const { ConfigLoader } = await importImpl(import.meta.url, 'models/config-loader.js');
  const { workerConfigDigest } = await importImpl(import.meta.url, 'config/aiwg-config.js');
  const discovery = await importImpl(import.meta.url, 'models/model-discovery.js');
  let ready = section.installFindings.filter(row => row.readiness === 'ready');
  const targets = ready.map(row => ({ cli: row.cli, version: row.installedVersion, executable: row.executable,
    accountScope: config.parallelism.clis?.[row.cli]?.accountScope ?? 'local-account',
    models: Object.values(config.parallelism.groups ?? {}).flatMap(group => group.members)
      .filter(member => member.cli === row.cli && member.enabled !== false)
      .map(member => ({ model: member.model, roles: member.roles })) }));
  // Name install blockers only for a CLI the operator targeted with --cli; other
  // configured-but-absent CLIs must not fail a run that qualifies the installed ones.
  const results = cli ? section.installFindings.filter(row => row.readiness === 'not-ready' && row.cli === cli)
    .map(row => ({ cli: row.cli, status: 'failed', code: row.code, message: row.message })) : [];
  const factoryObservations = new Map();
  const blockers = await factoryQualificationBlockers(targets, config, registry, factoryObservations);
  results.push(...blockers);
  ready = ready.filter(row => !blockers.some(blocker => blocker.cli === row.cli));
  if (!ready.length) return { status: 'failed', accountScopeNotice, targets, results, message: 'No configured worker CLIs ready for qualification; no qualification was recorded.' };

  if (!dryRun && !yes && (!process.stdin.isTTY || !process.stdout.isTTY)) {
    throw new Error('Qualification requires confirmation. Rerun aiwg doctor --probe-workers --qualify --yes (or use --dry-run).');
  }
  let models;
  try { models = await new ConfigLoader(projectDir).load(config.parallelism); }
  catch (error) {
    const { WorkerRoleEffortError } = await importImpl(import.meta.url, 'models/provider-policy.js');
    if (!(error instanceof WorkerRoleEffortError)) throw error;
    const { workerInvocationDiagnostic } = await importImpl(import.meta.url, 'serve/worker-invocation.js');
    return { status: 'failed', results: [], diagnostics: [workerInvocationDiagnostic(error)] };
  }
  const policy = models.defaults.workerSelection;
  // The namespace probe describes the systemd-unit launcher path only
  // (`aiwg ralph-external --launch-worker` and managed launches), which
  // re-probes and fails closed at launch. Tier 0 direct handoff runs the
  // rendered command from the conductor's own shell outside the conductor
  // harness's sandbox, so a blocked probe is reported, not a qualification
  // failure.
  const sandboxChecks = await checkWorkerSandboxLaunches({ projectDir, config, registry, cli, detectIsolation, probeNativeSandbox });
  const storeChanges = await host.prepareWorkerInstallationStore({ workerWritableRoots: [projectDir] });
  if (!dryRun && !yes) {
    const terminal = createInterface({ input: process.stdin, output: process.stderr });
    try {
      const answer = await terminal.question(`Record installation and configured model/role approval for ${JSON.stringify(targets)} and apply store changes ${JSON.stringify(storeChanges)}? This trusts the local CLI; ${liveRoleHooks ? 'LIVE role hook probes call a model and can incur charges' : 'no live model call is performed'}; Codex runs a sandboxed shell no-op and, only with flake.nix, an offline Nix readiness probe unless sandbox=external. ${accountScopeNotice} [y/N]: `);
      if (!/^y(es)?$/i.test(answer.trim())) return { status: 'declined', accountScopeNotice, targets, storeChanges, results: [] };
    } finally { terminal.close(); }
  }
  if (dryRun) return { status: 'dry-run', accountScopeNotice, targets, storeChanges, results: [] };
  await host.prepareWorkerInstallationStore({ workerWritableRoots: [projectDir], apply: true });
  for (const row of ready) {
    try {
      const cliConfig = config.parallelism.clis?.[row.cli] ?? {};
      const [namespace = 'providers', id = row.cli] = (cliConfig.adapter ?? `providers:${row.cli}`).split(':');
      const provider = registry.providers[id];
      const adapter = structuredClone(namespace === 'providers'
        ? provider?.workerAdapter ?? provider?.workerHealthAdapter : registry.workerAdapters?.[id]);
      if (!adapter || adapter.invocation.kind !== 'process') throw new Error('No bundled process driver');
      const codexSandbox = adapter.provider === 'codex' ? normalizeCodexSandboxSettings(cliConfig) : undefined;
      const workerWritableRoots = [projectDir, ...(codexSandbox?.extraWritableRoots ?? [])];
      const profile = cliConfig.invocationProfile ?? row.profile ?? 'direct-shell';
      if (adapter.invocationProfiles?.[profile]?.transport !== 'shell') throw new Error('Qualification requires a direct shell profile');
      Object.assign(adapter.invocationProfiles[profile].controls, workerRoleControlMappings(adapter.provider, row.installedVersion));
      const verifiedAt = new Date().toISOString();
      adapter.qualification = { status: 'qualified', fixtureDigest: await host.workerNegativeFixtureDigest(),
        verifiedAt, evidenceRef: WORKER_OPERATOR_APPROVAL };
      const trusted = await installedDriver(packageRoot, adapter);
      const loading = structuredClone(registry);
      for (const entry of Object.values(loading.providers)) delete entry.workerAdapter;
      loading.workerAdapters = {};
      if (namespace === 'providers') loading.providers[id].workerAdapter = adapter;
      else loading.workerAdapters[id] = adapter;
      await host.loadInstalledWorkerAdapters({ registry: loading, modules: trusted.modules, workerWritableRoots });
      const driver = host.createProvider(adapter.id);
      const executable = await executablePath(row.executable);
      const accountScope = cliConfig.accountScope ?? 'local-account';
      let observed = factoryObservations.get(row.cli);
      if (cliConfig.localModels) {
        const { discoverLocalEndpointModels } = await importImpl(import.meta.url, 'models/local-endpoint-models.js');
        observed = await discoverLocalEndpointModels({ cli: row.cli, provider: adapter.provider, source: cliConfig.localModels, runtimeVersion: row.installedVersion, accountBinding: accountScope });
      }
      // These are existing read-only catalog interfaces, never inference calls.
      if (!cliConfig.localModels && adapter.provider === 'codex') observed = await discovery.discoverCodexDebugModels(executable, undefined, { accountBinding: accountScope, runtimeVersion: row.installedVersion });
      else if (!cliConfig.localModels && adapter.provider === 'muse') observed = await discovery.discoverMuseCatalogModels({ accountBinding: accountScope, runtimeVersion: row.installedVersion });
      else if (!cliConfig.localModels && adapter.provider === 'cursor') observed = await (await importImpl(import.meta.url, 'models/cursor-models.js')).discoverCursorListModels(executable, undefined, { cliId: row.cli, accountBinding: accountScope, runtimeVersion: row.installedVersion, modelLimits: cliConfig.modelLimits });
      // Other providers can reuse previously discovered observations. No auth files are read.
      if (!cliConfig.localModels && adapter.provider !== 'cursor' && !observed?.models?.length) {
        try {
          const cache = JSON.parse(await fs.readFile(path.join(homedir(), '.cache/aiwg/model-catalog.v1.json'), 'utf8'));
          observed = cache.discovery?.instances?.[row.cli] ?? cache.discovery?.providers?.[adapter.provider];
        } catch { /* No prior discovery. Installation approval can still be recorded. */ }
      }
      const configured = targets.find(target => target.cli === row.cli).models;
      const approvedModels = [];
      const missing = [];
      for (const model of new Set(configured.map(member => member.model))) {
        if (!approveModel(model, observed)) missing.push(model);
      }
      function approveModel(model, source) {
        const found = source?.models?.find(entry => entry.id === model && entry.apiModelId === model && entry.llmProvider && entry.worker);
        if (!found || found.worker.availability !== 'accessible') return false;
        const approved = structuredClone(found);
        // Keep catalog facts and their timestamps. Approval cannot renew stale discovery,
        // invent context limits/data policy, or upgrade backend identity.
        if (approved.worker.runtimeVersion !== row.installedVersion || approved.worker.accountScope !== accountScope) return false;
        approved.worker.cliId = row.cli;
        approved.worker.endpointFingerprint = `local-cli:${row.cli}`;
        approved.worker.qualification = { status: 'qualified', roles: [...new Set(configured.filter(member => member.model === model).flatMap(member => member.roles))],
          verifiedAt, fixtureDigest: adapter.qualification.fixtureDigest, evidenceRef: WORKER_OPERATOR_APPROVAL };
        approved.worker.provenance.push({ fields: ['/qualification'], source: WORKER_OPERATOR_APPROVAL,
          kind: 'operator', observedAt: verifiedAt, digest: workerConfigDigest(approved.worker.qualification), confidence: 'reported' });
        approvedModels.push(approved);
        return true;
      }
      const installation = { ...trusted, adapter, profile, cliVersion: row.installedVersion,
        executable, now: Date.now(), cwd: projectDir, workerWritableRoots, inputRoots: [projectDir], outputRoots: [projectDir], environment: Object.fromEntries(adapter.invocationProfiles[profile].envAllowlist
          .filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]])),
        localModelsDigest: workerConfigDigest(cliConfig.localModels ?? null),
        ...(cliConfig.modelLimits ? { modelLimitsDigest: workerConfigDigest(cliConfig.modelLimits) } : {}),
        ...(codexSandbox ? { codexSandbox } : {}),
        effectiveConfigDigest: workerConfigDigest(policy), accountScope, policy, permissions: {},
        boundary: { kind: 'native', identity: 'operator-approved-cli', digest: workerConfigDigest(adapter.invocation), controls: [] } };
      const probeOptions = model => ({ live: liveRoleHooks, driver, model,
        effort: policy?.roleGuidance?.[(configured.find(member => member.model === model) ?? configured[0])?.roles[0]]?.initialEffort ?? 'medium' });
      // Claude lists no models. Its live check is also the only account evidence.
      const liveModels = liveRoleHooks && adapter.provider === 'claude' && !cliConfig.localModels;
      const firstModel = approvedModels[0]?.id ?? (liveModels ? missing[0] : undefined);
      const roleHookCheck = await qualifyRoleHookControls(installation, probeOptions(firstModel));
      if (liveModels) {
        const { claudeLiveModelDiscovery } = await importImpl(import.meta.url, 'models/claude-models.js');
        for (const model of [...missing]) {
          const check = model === firstModel ? roleHookCheck : await probeInstalledRoleHooks({ ...probeOptions(model),
            provider: adapter.provider, version: row.installedVersion, cwd: projectDir, executable,
            environment: installation.environment, profile: adapter.invocationProfiles[profile] });
          if (check?.status !== 'passed' || !check.modelEvidence) continue;
          const live = claudeLiveModelDiscovery(check.modelEvidence, { cliId: row.cli, runtimeVersion: row.installedVersion,
            accountBinding: accountScope, effort: check.effort, observedAt: check.observedAt, stdoutDigest: check.stdoutDigest });
          if (!approveModel(model, live)) continue;
          if (!observed?.models?.some(entry => entry.worker)) observed = live;
          missing.splice(missing.indexOf(model), 1);
        }
      }
      if (adapter.provider === 'cursor') await checkCursorWorkerAuth({ executable, environment: installation.environment, cwd: projectDir });
      const codexSandboxChecks = [];
      if (adapter.provider === 'codex') {
        const nativeChecks = new Map();
        for (const [groupId, group] of Object.entries(config.parallelism.groups ?? {})) {
          if (!group.members.some(member => member.cli === row.cli && member.enabled !== false)) continue;
          const sandbox = group.execution?.sandbox;
          const check = sandbox === 'external'
            ? await checkCodexWorkerSandbox({ sandbox })
            : nativeChecks.get(sandbox) ?? await checkCodexWorkerSandbox({ executable, environment: installation.environment, cwd: projectDir, sandbox, codexSandbox: installation.codexSandbox });
          nativeChecks.set(sandbox, check);
          codexSandboxChecks.push({ cli: row.cli, group: groupId, ...check });
        }
      }
      const scope = await host.inspectWorkerInstallation(driver, installation);
      installation.evidence = { scopeDigest: scope.scopeDigest, fixtureDigest: adapter.qualification.fixtureDigest,
        verifiedAt, evidenceRef: WORKER_OPERATOR_APPROVAL };
      const qualified = await host.qualifyWorkerInstallation(driver, installation);
      if (qualified.status !== 'ENABLED') throw new Error(qualified.reason);
      const invocationChecks = await checkWorkerInvocationBuilds({ projectDir, config, policy, cli: row.cli,
        observations: { models: approvedModels }, driver: {
          qualification: { adapter, installation },
          buildInvocation: async input => ({ argv: [executable, ...driver.buildWorkerArgs({ ...input, cliVersion: row.installedVersion, codexSandbox: installation.codexSandbox },
            adapter.invocationProfiles[profile], input.permissions)], stdin: adapter.invocation.stdin,
          envNames: Object.keys(installation.environment),
          ...(typeof driver.buildWorkerArtifacts === 'function' ? { artifacts: driver.buildWorkerArtifacts(input) } : {}) }),
        } });
      if (invocationChecks.some(check => check.status === 'blocked')) {
        results.push({ cli: row.cli, status: 'failed', invocationChecks, ...(codexSandboxChecks.length ? { codexSandboxChecks } : {}) });
        continue;
      }
      const result = await host.recordWorkerInstallation(driver, { cli: row.cli, installation, projectDir,
        binding: { cliVersion: row.installedVersion, profile, accountScope,
          endpointFingerprint: `local-cli:${row.cli}`, identityEvidence: 'runtime-configured' },
        modelObservations: { provider: adapter.provider, source: observed?.source ?? 'native', observedAt: observed?.observedAt ?? verifiedAt,
          runtimeVersion: row.installedVersion, accountScope: 'local-account', accountBinding: accountScope, models: approvedModels } });
      if (result.status !== 'ENABLED') throw new Error(result.reason);
      let warning;
      if (missing.length) {
        warning = `No exact current model observations for ${missing.join(', ')}. `;
        if (adapter.provider === 'cursor' && !cliConfig.localModels) {
          const listCommand = `'${executable.replaceAll("'", "'\\''")}' --list-models`;
          warning += observed?.error ? `Cursor model discovery failed: ${observed.error}. `
            : 'Cursor native discovery did not list these selectors as accessible. ';
          warning += `Inspect \`${listCommand}\` (the configured executable), correct its login/list failure or the exact selectors in parallelism.groups, `
            + `then run \`aiwg doctor --probe-workers --qualify --cli ${row.cli} --yes\` to record fresh observations and approval.`;
        } else if (adapter.provider === 'muse' && !cliConfig.localModels) {
          const evidence = missing.map(model => {
            const found = observed?.models?.find(entry => entry.id === model && entry.apiModelId === model && entry.llmProvider && entry.worker);
            if (!found) return `${model}: missing exact model_id/provider_id catalog row`;
            const gaps = [];
            if (found.worker.availability !== 'accessible') gaps.push('accessibility (is_current: true)');
            if (found.worker.runtimeVersion !== row.installedVersion) gaps.push('matching installed runtimeVersion');
            if (found.worker.accountScope !== accountScope) gaps.push('matching accountScope');
            return `${model}: missing ${gaps.join(', ')}`;
          });
          warning += `Muse catalog evidence: ${evidence.join('; ')}. `;
          if (observed?.error) warning += `Muse catalog discovery failed: ${observed.error}. `;
          warning += 'Open the configured Muse executable, sign in to the intended account and select the exact model '
            + 'so Muse updates ~/.local/share/muse/model-catalog/*.json; inspect the matching model_id, provider_id and is_current row. '
            + 'Catalog visibility alone does not establish accessibility. If Muse still omits is_current: true, '
            + 'this catalog cannot supply accessibility evidence; use a Muse version that supplies it before approval. '
            + `Then run \`aiwg doctor --probe-workers --qualify --cli ${row.cli} --yes\`; refreshing AIWG alone cannot supply missing native evidence.`;
        } else if (adapter.provider === 'claude' && !cliConfig.localModels) {
          warning += liveRoleHooks ? 'The live check did not show these exact models answering; see roleHookCheck. '
            : 'Claude Code has no model-list command, so only a live call can show the account reaches a model. ';
          warning += `Check the sign-in and model IDs, then run \`aiwg doctor --probe-workers --qualify --qualify-role-hooks-live --cli ${row.cli} --yes\` (inference charges apply).`;
        } else warning += 'Refresh model discovery before qualifying again.';
      } else if (!invocationChecks.length) {
        warning = `No model invocation checks ran for ${row.cli}. Configure an enabled model/role member in parallelism.groups, `
          + `then run \`aiwg doctor --probe-workers --qualify --cli ${row.cli} --yes\`.`;
      }
      const partial = !invocationChecks.length || (['cursor', 'muse'].includes(adapter.provider) && missing.length > 0)
        || (liveRoleHooks && roleHookCheck?.status !== 'passed');
      results.push({ cli: row.cli, status: partial ? 'partial' : 'qualified', models: approvedModels.map(model => model.id), invocationChecks,
        ...(roleHookCheck ? { roleHookCheck } : {}),
        ...(codexSandboxChecks.length ? { codexSandboxChecks } : {}),
        ...(warning ? { warning } : {}) });
    } catch (error) { results.push({ cli: row.cli, status: 'failed', message: error.message }); }
  }
  return { status: !ready.length || results.some(result => result.status === 'failed') ? 'failed'
    : results.some(result => result.warning) ? 'partial' : 'recorded', accountScopeNotice, targets, storeChanges, results,
  ...(sandboxChecks.length ? { sandboxChecks } : {}) };
}
