// Compatibility bridge for existing synchronous installers. Decisions still run
// in authorizeHookInstallation/authorizeAdminPlan, with the same ledger and lock.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getPackageRoot } from '../channel/manager.mjs';
import { getConfigPath } from '../config/aiwg-config.js';
import { projectAiwgPath } from '../config/project-artifacts.js';
import { boundedSpawnSync } from '../process/bounded-child-process.mjs';
import { helperEnvironment, DEPLOYMENT_HELPER_ENV_ALLOWLIST, DESKTOP_HELPER_ENV_ALLOWLIST } from '../process/cli-command.mjs';
import { deploymentAuthorized } from './deployment-authorization-context.js';
import { hooksAuthorized, type HookInstallationOptions, type PlannedHookWrite } from './hook-installation-plan.js';

/** Only a routing hint. Uncertain/malformed inputs always go to the existing adapter. */
function mayRequireReview(project: string, seen = new Set<string>()): boolean {
  const missing: string[] = [];
  let existing = path.resolve(project);
  for (;;) {
    try { project = path.resolve(fs.realpathSync(existing), ...missing.reverse()); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || path.dirname(existing) === existing) return true;
      missing.push(path.basename(existing)); existing = path.dirname(existing);
    }
  }
  for (let current = path.resolve(project);; current = path.dirname(current)) {
    if (seen.has(current)) return true;
    seen.add(current);
    try {
      const local = getConfigPath(current);
      const file = fs.existsSync(local) ? local : projectAiwgPath(current, 'aiwg.config');
      let config;
      try { config = JSON.parse(fs.readFileSync(file, 'utf8')); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return true; }
      if (config?.authorization?.hitl?.tiers?.administrative !== undefined) return true;
      if (config?.workspace?.member_of) return mayRequireReview(path.resolve(current, config.workspace.member_of), seen);
    } catch { return true; }
    if (path.dirname(current) === current) return false;
  }
}

export function authorizeSynchronousHookInstallation(project: string, operation: string, writes: PlannedHookWrite[],
  options: HookInstallationOptions = {}, inputs?: unknown): void {
  if (deploymentAuthorized() || hooksAuthorized()) return;
  project = options.authorizationProject ?? project;
  if (!mayRequireReview(project)) return;
  const helper = path.join(getPackageRoot(), 'tools/cli/hook-admin-plan.mjs');
  const module = pathToFileURL(path.join(getPackageRoot(), 'dist/src/cli/hook-installation-plan.js')).href;
  const authority = { grantId: options.grantId, digest: options.digest, dryRun: options.dryRun,
    authorizationProject: options.authorizationProject };
  const result = boundedSpawnSync(process.execPath, [helper, module], 'quick', {
    input: JSON.stringify({ project, operation, writes, options: authority, inputs }), encoding: 'utf8',
    env: { ...helperEnvironment(process.env, [...DEPLOYMENT_HELPER_ENV_ALLOWLIST, ...DESKTOP_HELPER_ENV_ALLOWLIST,
      'AIWG_EFFECT_LEDGER_TEST_KEY']), AIWG_CLI_DRY_RUN: '1' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr?.toString().trim() || 'Hook administrative authorization unavailable');
  if (options.dryRun && result.stdout) process.stdout.write(result.stdout.toString());
}
