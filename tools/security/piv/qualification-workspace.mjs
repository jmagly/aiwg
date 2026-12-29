// Bootstrap through public writers; every intended resource is recorded before mutation and can be resumed.
import { existsSync, readFileSync, mkdtempSync, lstatSync } from 'node:fs';
import { generateKeyPairSync, randomUUID, createPrivateKey } from 'node:crypto';
import { join } from 'node:path';
import { impl, requireCase } from './qualification-api.mjs';
import { freshWorkspace } from './qualification-account.mjs';
import { hash } from './qualification-evidence.mjs';
import { recordBootstrapProgress } from './qualification-recovery.mjs';
import { guardQualificationWrite, invalidationGate, reviewedTools } from './qualification-plan.mjs';
import { refusedAdoptionCleanup } from './qualification-rollback.mjs';
import { selectCandidate, canonicalSerial } from './qualification-candidate.mjs';
import { workspaceLease } from './qualification-workspace-lock.mjs';
import { creationManifest, MAX_CREATION_BYTES } from './qualification-creation.mjs';
import { createWorkspaceGit } from './qualification-git.mjs';
export async function bootstrapWorkspace(ctx) {
  const { directoryIdentity } = await impl('effects/host-registry/identity.mjs');
  const identity = directoryIdentity(ctx.options.workspace);
  const lease = await workspaceLease(identity);
  let failed = false;
  try { return await lockedBootstrap(ctx); }
  catch (error) { failed = true; throw error; }
  finally { try { await lease.release(); } catch (error) { if (!failed) throw error; } }
}
async function lockedBootstrap(ctx) {
  const ownership = await freshWorkspace(ctx.options);
  const { prepareAdoption, confirmAdoptionKeys } = await impl('effects/host-registry/adopt.js');
  const { commitOperation, objectDigest, emptyRegistry } = await impl('effects/host-registry/operation.js');
  const { prepareInit } = await impl('effects/host-registry/init.js');
  const { prepareRegisteredRecord } = await impl('effects/host-registry/registration-routing.js');
  const { readJevRegistry } = await impl('effects/host-registry/store.mjs');
  const { parseRegistryArgs } = await impl('effects/host-registry/arguments.js');
  const { authorizeOperation } = await impl('effects/host-registry/authorize.js');
  const { directoryIdentity, sameDirectoryIdentity } = await impl('effects/host-registry/identity.mjs');
  const { accountPaths, checkedAncestors, checkedFile } = await impl('effects/host-registry/files.mjs');
  const workspace = ctx.options.workspace, control = join(workspace, '.aiwg'), paths = accountPaths();
  const initial = await readJevRegistry(), before = initial?.registry ?? emptyRegistry();
  const key = ownership ? null : generateKeyPairSync('ed25519');
  const id = ownership?.routine.id ?? 'piv-routine-' + randomUUID(), project = ownership?.projectScope ?? 'piv-qualification-' + randomUUID();
  const keyDirectory = join(paths.security, 'qualification-routines'), keyPath = ownership?.routine.path ?? join(keyDirectory, id + '.key');
  requireCase(keyPath === join(keyDirectory, id + '.key'), 'PIV_WORKSPACE_RECOVERY_REQUIRED');
  const config = Buffer.from(JSON.stringify({ effects: { tenant: 'local', project, keyProvider: { type: 'file', path: keyPath } } }));
  const identity = directoryIdentity(workspace), { path: _path, ...physical } = identity;
  ctx.bootstrapProjectId = ownership?.projectId ?? `project-${objectDigest(physical).slice(7, 62)}`;
  const after = structuredClone(before);
  after.tools = ctx.reviewedTools ?? await reviewedTools(ctx);
  if (!after.providers.some(p => p.id === id)) after.providers.push({ id, kind: 'file', path: keyPath,
    publicSpkiDer: ownership?.routine.publicKey ?? key.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), escrowLocations: [] });
  if (!ownership) {
    after.projects.push({ id: ctx.bootstrapProjectId, workspace: identity, artifactRoot: { path: control }, ceilingPreimages: [], routine: {}, approvals: [], retiredApprovals: [] });
  } else if (!after.projects.some(p => p.id === ctx.bootstrapProjectId)) after.projects.push({ id: ctx.bootstrapProjectId, workspace: identity, artifactRoot: { path: control }, ceilingPreimages: [], routine: {}, approvals: [], retiredApprovals: [] });
  const selected = await selectCandidate(ctx, after);
  requireCase(!ownership || ownership.providerId === selected.provider.id && canonicalSerial(ownership.approvalIdentity?.serial ?? '') === canonicalSerial(ctx.options['device-serial'])
    && ownership.approvalIdentity?.slot === ctx.options['approval-slot'] && ownership.approvalIdentity?.publicKey === ctx.measured.publicKey,
  'PIV_WORKSPACE_RECOVERY_REQUIRED');
  if (!selected.existing) after.providers.push(selected.provider);
  // A resumed legacy workspace will still install a root and enroll strict project authority.
  if (ownership && before.projects.some(p => p.id === ctx.bootstrapProjectId && p.approvalPolicy !== 'strict-independent')) {
    after.projects = after.projects.map(p => p.id === ctx.bootstrapProjectId ? { ...p, plannedStrictEnrollment: true } : p);
  }
  await invalidationGate(ctx, before, after, selected.provider);
  // Refuse an account race before the first write, including the run record.
  let currentOwnership;
  try { currentOwnership = await freshWorkspace(ctx.options); } catch { requireCase(false, 'PIV_WORKSPACE_CHANGED'); }
  requireCase(JSON.stringify(currentOwnership) === JSON.stringify(ownership), 'PIV_WORKSPACE_CHANGED');
  requireCase(sameDirectoryIdentity(identity, directoryIdentity(workspace)), 'PIV_WORKSPACE_RECOVERY_REQUIRED');
  requireCase((await readJevRegistry())?.digest === initial?.digest, 'PIV_REGISTRY_CHANGED');
  ctx.staging = mkdtempSync(join(ctx.options['evidence-dir'], 'run-'));
  const manifest = creationManifest(ctx);
  manifest.record(ctx.staging);
  let adopted = false;
  try {
    const record = ownership ?? { createdBy: 'aiwg-piv-qualification', workspace: identity, projectId: ctx.bootstrapProjectId,
      projectScope: project, providerId: selected.provider.id, configDigest: hash(config),
      approvalIdentity: { serial: ctx.options['device-serial'], slot: ctx.options['approval-slot'], publicKey: ctx.measured.publicKey },
      routine: { id, path: keyPath, publicKey: key.publicKey.export({ format: 'der', type: 'spki' }).toString('base64') },
      intendedResources: [control, join(workspace, '.git'), keyPath, 'project:' + ctx.bootstrapProjectId,
        'provider:' + selected.provider.id, ...(ctx.newTools ?? []).map(t => 'tool:' + t.record.id)] };
    if (!ownership) manifest.file(join(ctx.staging, 'workspace.json'), JSON.stringify(record, null, 2) + '\n');
    ctx.ownership = { ...record, directory: ownership?.directory ?? ctx.staging };
    ctx.report.vectors.push({ name: 'bootstrap-ownership', digest: hash(readFileSync(join(ctx.ownership.directory, 'workspace.json'))) });
    ctx.dependencies.runStarted?.(ctx.staging);
    const { initializeSecurityDirectory } = await impl('effects/host-registry/initialize.mjs');
    manifest.parents(paths.security); initializeSecurityDirectory();
    requireCase(manifest.directory(control) || ownership, 'PIV_WORKSPACE_CHANGED');
    checkedAncestors(control, paths.account.uid, control);
    // A refused cleanup may have removed only part of the template-free Git skeleton.
    if (!existsSync(join(workspace, '.git')) || ownership) createWorkspaceGit(ctx, manifest, ownership ? (path, kind) => {
      if (kind === 'directory') checkedAncestors(path, paths.account.uid, path);
      else checkedFile(path, paths.account.uid, MAX_CREATION_BYTES);
    } : undefined);
    requireCase(lstatSync(join(workspace, '.git')).isDirectory(), 'PIV_WORKSPACE_RECOVERY_REQUIRED');
    manifest.directory(keyDirectory); checkedAncestors(keyDirectory, paths.account.uid, keyDirectory);
    if (!existsSync(keyPath)) {
      requireCase(key, 'PIV_ROUTINE_RECOVERY_REQUIRED');
      requireCase(manifest.file(keyPath, key.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')), 'PIV_ROUTINE_RECOVERY_REQUIRED');
    } else {
      const privateKey = createPrivateKey({ key: Buffer.from(checkedFile(keyPath, paths.account.uid, 16384).toString(), 'base64'), type: 'pkcs8', format: 'der' });
      const { createPublicKey } = await import('node:crypto');
      requireCase(createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).toString('base64') === record.routine.publicKey, 'PIV_ROUTINE_RECOVERY_REQUIRED');
    }
    if (!existsSync(join(control, 'aiwg.config'))) {
      requireCase(manifest.file(join(control, 'aiwg.config'), config), 'PIV_WORKSPACE_CHANGED');
    }
    if (!(await readJevRegistry())?.registry.projects.some(p => p.id === ctx.bootstrapProjectId)) {
      const adoptArgs = parseRegistryArgs(['--workspace', workspace, '--tenant', 'local', '--project', project,
        '--expected-config-digest', hash(config), '--expected-registry-digest', (await readJevRegistry())?.digest ?? 'absent', '--trust', 'none',
        '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem', 'delivery', '--dormant',
        '--subsystem', 'custom', '--id', id, '--kind', 'file', '--path', keyPath, '--confirm-loaded-key', '--interactive']);
      const adoption = await guardQualificationWrite(ctx, await prepareAdoption(adoptArgs));
      await confirmAdoptionKeys(adoption, adoptArgs, ctx.interaction);
      await adoption.recheck();
      requireCase((await readJevRegistry())?.digest === adoption.view?.digest, 'PIV_REGISTRY_CHANGED');
      await commitOperation(adoption, { method: 'terminal', planDigest: objectDigest(adoption.plan), receiptEffectIds: [], at: new Date().toISOString() });
      adopted = true;
      recordBootstrapProgress(ctx, { created: ['project:' + ctx.bootstrapProjectId, 'provider:' + id], registryDigest: (await readJevRegistry()).digest });
    }
  } catch (error) {
    if (!adopted && ctx.ownership) {
      try { await refusedAdoptionCleanup(ctx, ownership, manifest)(); } catch { /* preserve the original refusal */ }
    }
    throw error;
  }
  if (!existsSync(join(control, 'effects/custom/keyring.json'))) {
    const args = parseRegistryArgs(['--workspace', workspace, '--subsystem', 'custom', '--expected-registry-digest', (await readJevRegistry()).digest, '--interactive']);
    await authorizeOperation(await guardQualificationWrite(ctx, await prepareInit(args)), args, ctx.interaction);
    recordBootstrapProgress(ctx, { created: join(control, 'effects/custom/keyring.json'), registryDigest: (await readJevRegistry()).digest });
  }
  for (const { path, record, digest } of ctx.newTools ?? []) {
    const view = await readJevRegistry();
    if (view.registry.tools.some(t => t.id === record.id && objectDigest(t) === objectDigest(record))) continue;
    const args = parseRegistryArgs(['--workspace', workspace, '--record-kind', 'tool', '--record-file', path,
      '--expected-registry-digest', view.digest, '--interactive']);
    const { readRegistrationRecord } = await impl('effects/host-registry/registration-input.js');
    const prepared = await prepareRegisteredRecord(args, input => {
      const bytes = readRegistrationRecord(input);
      requireCase(hash(bytes) === digest, 'PIV_REVIEWED_DESCRIPTOR_CHANGED');
      return bytes;
    });
    await authorizeOperation(await guardQualificationWrite(ctx, prepared), args, ctx.interaction);
    recordBootstrapProgress(ctx, { created: 'tool:' + record.id, registryDigest: (await readJevRegistry()).digest });
  }
}
