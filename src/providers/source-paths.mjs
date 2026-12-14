// Compare logical deployment sources without leaking temporary or backup owners.
import fs from 'node:fs';
import path from 'node:path';

export const sourcePathApi = file => /^(?:[a-z]:[\\/]|\\\\)/i.test(file) ? path.win32 : path;
export function sourceIdentity(file) {
  const api = sourcePathApi(file);
  let resolved = api.resolve(file);
  try { resolved = fs.realpathSync.native(resolved); } catch { /* obsolete or injected path */ }
  resolved = resolved.replaceAll('\\', '/').replace(/^\/\/\?\/UNC\//i, '//').replace(/^\/\/\?\//, '');
  return api === path.win32 ? resolved.toLowerCase() : resolved;
}
export function sourceWithin(root, file) {
  const base = sourceIdentity(root), child = sourceIdentity(file);
  return child === base || child.startsWith(`${base}/`);
}
export function isStagingSource(file = '') {
  return /(?:^|[/\\])aiwg-(?:rule-deploy|rule-input|deploy-input)-[^/\\]+(?:[/\\]|$)/i.test(file);
}
export function isBackupSource(file = '') {
  const backup = value => /(?:^|\/)\.aiwg\/backups(?:\/|$)/i.test(value.replaceAll('\\', '/'));
  if (backup(file)) return true;
  try { return backup(fs.realpathSync(file)); } catch { return false; }
}
export function withoutBackupSources(config, target) {
  if (!config?.installed || Array.isArray(config.installed)) return config;
  return { ...config, installed: Object.fromEntries(Object.entries(config.installed)
    .filter(([, entry]) => !entry?.localPath || !isBackupSource(path.resolve(target, entry.localPath)))) };
}

export function assertLogicalReceiptSources(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (['skillSource', 'flowSource', 'sourcePath'].includes(key) && typeof child === 'string' && isStagingSource(child)) {
      throw new Error(`Cannot save an unmapped AIWG staging ${key}; redeploy from the original source.`);
    }
    assertLogicalReceiptSources(child);
  }
}
