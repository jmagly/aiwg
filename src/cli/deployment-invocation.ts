// Read-only startup routing; the sole permission decision remains authorizeAdminPlan.
import path from 'node:path';
import { getProjectDir } from '../config/aiwg-config.js';
import { administrativeTierConfigured } from '../policy/admin-plan.js';
import type { DeploymentCommand } from './deployment-intent.js';

const commands: Record<string, DeploymentCommand> = { use: 'use', refresh: 'refresh', '--refresh': 'refresh',
  sync: 'refresh', '--sync': 'refresh', update: 'update', '-update': 'update', '--update': 'update', upgrade: 'update' };
export async function deploymentGoverningProject(command: string, args: string[], cwd: string) {
  const canonical = commands[command];
  if (!canonical || args.includes('--help') || args.includes('-h')) return undefined;
  const target = path.resolve(getProjectDir({ cwd }, args));
  const project = await administrativeTierConfigured(cwd) ? cwd
    : await administrativeTierConfigured(target) ? target : undefined;
  return project ? { command: canonical, project } : undefined;
}
