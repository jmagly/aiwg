// Validate the recorded permission election and describe unenforced tool settings.
import { importImpl } from '../../_resolve-impl.mjs';
import { StateManager } from '../state-manager.mjs';
import { loadResumeState } from './loop-overseer.mjs';
const owner = await importImpl(import.meta.url, 'cli/ralph-permissions.js');
export const { RALPH_PERMISSION_HELP } = owner;

export function loopStartupProvider(projectRoot, options) {
  const saved = options.resume ? loadResumeState({ projectRoot, stateManager: new StateManager(projectRoot) }) : null;
  if (options.resume && !saved) throw new Error('No external Ralph loop to resume');
  if (saved) owner.requireRalphResumeOptIn(saved.config?.dangerous === true, options.dangerous);
  const provider = saved?.config?.provider ?? options.provider ?? 'claude';
  owner.validateRalphDangerous(provider, options.dangerous);
  return provider;
}

export function configureLoopPermissions(adapter, config, overrides) {
  const dangerous = (overrides ?? config).dangerous === true;
  if (overrides) owner.requireRalphResumeOptIn(config.dangerous === true, dangerous);
  owner.validateRalphDangerous(adapter.getName(), dangerous);
  const profile = adapter.loopPermissions;
  if (profile.uncontrolled.length) {
    console.log(`AIWG cannot enforce approvals for ${adapter.getName()} (${profile.uncontrolled.join(' and ')}); the tool's own settings apply.`);
  }
  if (dangerous) console.log(`[External Ralph] --dangerous: ${adapter.getName()} session permission bypass enabled; analysis retains its restrictions.`);
  return dangerous;
}
