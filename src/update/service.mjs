/**
 * Install-aware AIWG update service.
 *
 * This is the single package-update primitive shared by `aiwg update` and
 * `aiwg refresh`. It deliberately keeps provider/framework redeployment in
 * the calling handlers.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { getPackageRoot, loadConfig } from '../channel/manager.mjs';
import {
  assertCanonicalInstallation,
  assertInstallationUpdateManager,
  createInstallationIdentity,
  loadInstallationIdentity,
  saveInstallationIdentity,
} from '../installation/manager.mjs';
import { executeManagerCommand } from '../installation/manager-command.mjs';

const VALID_MODES = new Set(['npm', 'web', 'source']);

function readPackageName(packageRoot) {
  try {
    return JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8')).name;
  } catch {
    return null;
  }
}

export async function detectInstallMode(options = {}) {
  const packageRoot = options.packageRoot ?? getPackageRoot();
  const override = options.env?.AIWG_INSTALL_MODE ?? process.env.AIWG_INSTALL_MODE;
  const config = options.config ?? await loadConfig(options);
  let identity = options.identity ?? config.installation ?? null;
  let identityPersistent = Boolean(config.installation) || options.identityPersistent === true;
  if (!identity && options.config) {
    const method = override ?? (readPackageName(packageRoot) === '@aiwg/cli'
      ? 'web'
      : (config.devMode || config.channel === 'edge' || existsSync(path.join(packageRoot, '.git'))) ? 'source' : 'npm');
    identity = createInstallationIdentity({
      ...options,
      actualRoot: packageRoot,
      method,
      channel: config.channel,
      runMode: config.devMode ? 'development' : undefined,
    });
  } else if (!identity) {
    identity = loadInstallationIdentity({ ...options, actualRoot: packageRoot });
    identityPersistent = Boolean(identity);
  }

  if (override && !VALID_MODES.has(override)) {
    throw new Error(`AIWG_INSTALL_MODE must be one of: ${[...VALID_MODES].join(', ')}`);
  }
  if (override && identity && override !== identity.method) {
    throw new Error(`AIWG_INSTALL_MODE=${override} conflicts with the canonical installation method ${identity.method}. Use \`aiwg installation switch\` instead.`);
  }
  if (identity) {
    const status = assertCanonicalInstallation({ ...options, actualRoot: packageRoot, identity });
    return { mode: identity.method, packageRoot, packageName: readPackageName(packageRoot), identity, identityPersistent, installation: status };
  }

  if (override) {
    if (!VALID_MODES.has(override)) {
      throw new Error(`AIWG_INSTALL_MODE must be one of: ${[...VALID_MODES].join(', ')}`);
    }
    return { mode: override, packageRoot, packageName: readPackageName(packageRoot) };
  }
  const packageName = readPackageName(packageRoot);
  if (packageName === '@aiwg/cli') return { mode: 'web', packageRoot, packageName };
  if (config.devMode || config.channel === 'edge' || existsSync(path.join(packageRoot, '.git'))) {
    return { mode: 'source', packageRoot, packageName };
  }
  return { mode: 'npm', packageRoot, packageName };
}

function npmTag(channel) {
  if (channel === 'next') return 'next';
  if (channel === 'nightly') return 'nightly';
  return 'latest';
}

/**
 * Update the active distribution.
 *
 * Both npm packages update their own program through the recorded manager.
 * Legacy `web` identities also refresh signed resources after the npm update.
 * `source` is intentionally manual.
 */
export async function updateInstallation(options = {}) {
  const config = options.config ?? await loadConfig();
  const detected = await detectInstallMode({ ...options, config });
  if (detected.installation) assertInstallationUpdateManager(detected.installation);
  const channel = options.channel ?? detected.identity?.channel ?? config.channel ?? 'stable';
  const dryRun = options.dryRun === true;
  const offline = options.offline === true;
  if (options.manager && path.resolve(options.manager) !== detected.identity?.managerExecutable) {
    throw new Error('deployment-manager-mismatch');
  }
  if (options.version && !/^[a-zA-Z0-9][a-zA-Z0-9.+-]*$/.test(options.version)) throw new Error('Invalid requested update version');

  if (detected.mode === 'source') {
    return {
      ...detected,
      channel,
      status: 'manual',
      changed: false,
      message: `Source checkout detected at ${detected.packageRoot}. Update it with 'git pull --ff-only', then run 'npm ci && npm run build'; AIWG will not overwrite it with npm.`,
    };
  }

  const tag = npmTag(channel);
  const packageName = detected.packageName === '@aiwg/cli' ? '@aiwg/cli' : 'aiwg';
  const target = `${packageName}@${options.version ?? tag}`;
  const command = ['install', '--global', target, ...(offline ? ['--offline'] : [])];
  const managerExecutable = detected.identity?.managerExecutable
    ?? (detected.mode === 'web' ? findOwningNpm(detected.packageRoot, options) : null);
  if (!managerExecutable) {
    throw new Error(`Cannot update ${packageName}: no package manager is recorded. Run: npm install --global ${target}`);
  }
  if (!dryRun) {
    executeManagerCommand(managerExecutable, command, options);
    if (detected.identity && detected.identityPersistent && options.persistIdentity !== false) {
      saveInstallationIdentity({ ...detected.identity, managerExecutable, channel }, options);
    }
  }
  const resourceMessage = !dryRun && detected.mode === 'web'
    ? await refreshResourcesAfterProgramUpdate(options, channel) : '';
  return {
    ...detected,
    channel,
    status: dryRun ? 'dry-run' : 'updated',
    changed: !dryRun,
    command: `${managerExecutable} ${command.join(' ')}`,
    message: dryRun
      ? `Would update ${target} through the recorded package manager.`
      : `Updated ${target} through the recorded package manager.${resourceMessage ? `\n${resourceMessage}` : ''}`,
  };
}

// Releases before 2026.12.6 recorded no package manager for @aiwg/cli. Use the npm a
// new installation would record, but only when its global folder holds this copy:
// any other npm would update a different installation and report success.
function findOwningNpm(packageRoot, options) {
  const npm = createInstallationIdentity({ ...options, actualRoot: packageRoot, method: 'web' }).managerExecutable;
  if (!npm) return null;
  try {
    const globalRoot = String(executeManagerCommand(npm, ['root', '--global'], {
      ...options, execOptions: { ...options.execOptions, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 },
    })).trim();
    return realpathSync(path.join(globalRoot, '@aiwg/cli')) === realpathSync(packageRoot) ? npm : null;
  } catch {
    return null;
  }
}

// Resource availability never changes the result of a successful program update.
async function refreshResourcesAfterProgramUpdate(options, channel) {
  if (options.offline) return 'Signed resources were not refreshed while offline; keeping cached resources.';
  try {
    const refresh = options.refreshWebResources ?? (async selector => {
      const { resolveWebRelease } = await import('../resources/web-release.js');
      return resolveWebRelease({ selector });
    });
    await refresh(options.version ?? channel);
    return `Refreshed signed resources for ${options.version ?? channel}.`;
  } catch (error) {
    const detail = String(error instanceof Error ? error.message : error).replace(/[\r\n]+/g, ' ');
    return `Signed resources could not be refreshed (${detail}); keeping cached resources.`;
  }
}
