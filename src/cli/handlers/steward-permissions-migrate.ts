// Show every migration write, then ask a person in the terminal before anything changes.
// Signed grants do not apply: they need an approval policy in this project's own authorization block,
// and a project that has that block has nothing to migrate.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getConfigPath, readAiwgConfig, readAiwgConfigCandidate, writeAiwgConfig,
  type AiwgConfig } from '../../config/aiwg-config.js';
import { projectAiwgPath } from '../../config/project-artifacts.js';
import { archiveLegacyPermissionManifests, backupConfig, normalizeProjectPermissions } from '../../policy/authorization.js';
import { administrativeResource, administrativeTierConfigured, authorizeAdminPlan, captureAdminFile, recheckAdminFiles } from '../../policy/admin-plan.js';
import { hitlDigest } from '../../policy/hitl.js';
import { REPO_ACCESS_MANIFEST_PATHS } from '../../policy/repo-access.js';
import { isInteractive } from '../env.js';
import { AiwgError, EXIT_CODES } from '../errors.js';
import type { HandlerContext } from './types.js';

export async function migrateStewardPermissions(projectDir: string, args: string[], ctx?: HandlerContext): Promise<void> {
  const apply = args.includes('--apply');
  const dryRun = args.includes('--dry-run') || Boolean(ctx?.dryRun);
  if ((!apply && !dryRun) || (args.includes('--apply') && args.includes('--dry-run'))) throw new AiwgError({
    code: 'ERR_USAGE_PERMISSION_MIGRATION_MODE', message: 'Choose exactly one of --dry-run or --apply.', exitCode: EXIT_CODES.USAGE,
  });
  const file = getConfigPath(projectDir);
  const location = await captureAdminFile(join(projectDir, '.aiwg-location'));
  const copy = projectAiwgPath(projectDir, 'aiwg.config');
  const copyDirectoryExists = existsSync(dirname(copy));
  // Capture absent manifests too: a new source appearing during consent must refuse.
  const manifests = REPO_ACCESS_MANIFEST_PATHS.map(path => join(projectDir, path));
  const inputs = [location, ...await Promise.all([...new Set([file, copy, ...manifests])].map(captureAdminFile))];
  const config = await readAiwgConfig(projectDir);
  if (!config) throw new AiwgError({ code: 'ERR_CONFIG_NOT_FOUND',
    message: `No .aiwg/aiwg.config found in ${projectDir}`, exitCode: EXIT_CODES.CONFIG });
  const normalized = await normalizeProjectPermissions(projectDir, config);
  await recheckAdminFiles(inputs);
  if (normalized === config) {
    console.log('  ✓ Permission model is already normalized; no changes needed.');
    return;
  }
  const before = inputs.find(input => input.file === file)!.before;
  if (!before) throw new Error('Refusing to migrate an empty aiwg.config');
  // A stable name keeps the digest the same in --dry-run and --apply.
  const backup = projectAiwgPath(projectDir, `backups/aiwg.config.permissions-${hitlDigest(before).slice(7)}.bak`);
  const archives = inputs.filter(input => manifests.includes(input.file) && input.before !== null)
    .map(input => ({ source: input.file, target: `${input.file}.migrated.bak`, content: input.before }));
  inputs.push(...await Promise.all([backup, ...archives.map(item => item.target)].map(captureAdminFile)));
  const configFiles = [file, ...(copy !== file && copyDirectoryExists ? [copy] : [])];
  const requiresApproval = Object.values(normalized.authorization?.permissions ?? {})
    .some(permission => permission.effect !== 'deny' && permission.actions.length > 0);
  console.log(requiresApproval ? '  Legacy permission conversion requires approval.'
    : '  Writing an initial default-deny authorization block (no allowing legacy permissions).');
  const model = normalized.authorization;
  console.log(`  Result: ${Object.keys(model?.permissions ?? {}).length} permissions, ${Object.keys(model?.roles ?? {}).length} roles, ${model?.assignments.length ?? 0} assignments; default deny.`);
  if (requiresApproval && !dryRun) {
    if (await administrativeTierConfigured(projectDir)) throw new AiwgError({ code: 'ERR_AUTHORIZATION_APPROVAL',
      message: 'Your policy requires a signed approval, which this command cannot use. Nothing was changed.',
      hint: 'Run `aiwg config authorization adoption-plan` and approve each permission it proposes.', exitCode: EXIT_CODES.GENERAL });
    if (!isInteractive()) throw new AiwgError({ code: 'ERR_AUTHORIZATION_APPROVAL',
      message: 'A person has to approve this change in a terminal. Nothing was changed; --yes does not approve it.',
      hint: 'Review it with `aiwg steward permissions migrate --dry-run`, then run --apply in a terminal.', exitCode: EXIT_CODES.GENERAL });
  }
  const recheck = async () => {
    await recheckAdminFiles(inputs);
    if (projectAiwgPath(projectDir, 'aiwg.config') !== copy || existsSync(dirname(copy)) !== copyDirectoryExists) {
      throw new Error('administrative-plan-stale');
    }
  };
  const candidateCheck = async (candidate: AiwgConfig): Promise<boolean> => {
    await readAiwgConfigCandidate(projectDir, structuredClone(candidate));
    await recheck();
    const writes = [
      ...configFiles.map(file => ({ file, content: JSON.stringify(candidate, null, 2) + '\n' })),
      { file: backup, content: before },
      ...archives.flatMap(item => [{ file: item.source, content: null }, { file: item.target, content: item.content }]),
    ].map(write => ({ ...write, beforeDigest: hitlDigest(inputs.find(input => input.file === write.file)!.before) }));
    const plan = { operation: 'steward.permissions.migrate', requiresApproval,
      inputs: inputs.map(({ file, before }) => ({ file, beforeDigest: hitlDigest(before) })), writes };
    const resources = writes.map(write => administrativeResource(projectDir, write.file));
    const authority = { requireApproval: true, signal: ctx?.signal };
    if (requiresApproval) {
      const preview = await authorizeAdminPlan(projectDir, 'admin.policy.write', plan, resources, { ...authority, dryRun: true });
      console.log(JSON.stringify({ ...preview, plan }, null, 2));
      if (!dryRun) await authorizeAdminPlan(projectDir, 'admin.policy.write', plan, resources, authority);
    } else console.log(JSON.stringify({ plan, inputDigest: hitlDigest(plan) }, null, 2));
    await recheck();
    if (dryRun) return true;
    await backupConfig(projectDir, backup);
    return false;
  };
  // Preview must not acquire a filesystem lock or change directory mtimes.
  if (dryRun) { await candidateCheck(normalized); return; }
  await writeAiwgConfig(projectDir, normalized, candidateCheck);
  const archived = await archiveLegacyPermissionManifests(projectDir);
  console.log(`  ✓ Migration applied atomically. Backup: ${backup}`);
  if (archived.length) console.log(`  ✓ Archived legacy manifests: ${archived.join(', ')}`);
}
