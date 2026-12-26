// Bootstrap only the empty qualification workspace through existing adoption, init and registration owners.
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { impl, requireCase } from './qualification-api.mjs';
import { freshWorkspace } from './qualification-account.mjs';
import { hash } from './qualification-evidence.mjs';
export async function bootstrapWorkspace(ctx) {
  await freshWorkspace(ctx.options);
  const { prepareAdoption, confirmAdoptionKeys } = await impl('effects/host-registry/adopt.js');
  const { commitOperation, objectDigest } = await impl('effects/host-registry/operation.js');
  const { prepareInit } = await impl('effects/host-registry/init.js');
  const { prepareRegistration } = await impl('effects/host-registry/registration.js');
  const { readJevRegistry } = await impl('effects/host-registry/store.mjs');
  const { parseRegistryArgs } = await impl('effects/host-registry/arguments.js');
  const { authorizeOperation } = await impl('effects/host-registry/authorize.js');
  const workspace = ctx.options.workspace, control = join(workspace, '.aiwg');
  const id = 'piv-routine-' + randomUUID(), project = 'piv-qualification-' + randomUUID();
  // No private inputs are taken from the operator; this fresh software key signs only routine test records.
  mkdirSync(control, { mode: 0o700 });
  // A fresh local Git repository supplies the ordinary independent checkpoint sink, without commits.
  const git = spawnSync('/usr/bin/git', ['-c', 'init.templateDir=', '-C', workspace, 'init', '--quiet'],
    { cwd: '/', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C', HOME: ctx.account.homedir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
      encoding: 'utf8', timeout: 5000, maxBuffer: 8192 });
  requireCase(!git.error && git.status === 0, 'PIV_WORKSPACE_GIT_INIT_FAILED');
  const { initializeSecurityDirectory } = await impl('effects/host-registry/initialize.mjs');
  const { checkedAncestors } = await impl('effects/host-registry/files.mjs');
  const paths = initializeSecurityDirectory(), keyDirectory = join(paths.security, 'qualification-routines');
  mkdirSync(keyDirectory, { recursive: true, mode: 0o700 });
  checkedAncestors(keyDirectory, paths.account.uid, keyDirectory);
  const keyPath = join(keyDirectory, id + '.key');
  writeFileSync(keyPath, generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'), { mode: 0o600, flag: 'wx' });
  const config = Buffer.from(JSON.stringify({ effects: { tenant: 'local', project, keyProvider: { type: 'file', path: keyPath } } }));
  writeFileSync(join(control, 'aiwg.config'), config, { mode: 0o600, flag: 'wx' });
  const adoptArgs = parseRegistryArgs(['--workspace', workspace, '--tenant', 'local', '--project', project,
    '--expected-config-digest', hash(config), '--expected-registry-digest', (await readJevRegistry())?.digest ?? 'absent', '--trust', 'none',
    '--subsystem', 'review', '--dormant', '--subsystem', 'job', '--dormant', '--subsystem', 'delivery', '--dormant',
    '--subsystem', 'custom', '--id', id, '--kind', 'file', '--path', keyPath, '--confirm-loaded-key', '--interactive']);
  const adoption = await prepareAdoption(adoptArgs);
  await confirmAdoptionKeys(adoption, adoptArgs, ctx.interaction);
  await commitOperation(adoption, { method: 'terminal', planDigest: objectDigest(adoption.plan), receiptEffectIds: [], at: new Date().toISOString() });
  const args = parseRegistryArgs(['--workspace', workspace, '--subsystem', 'custom', '--expected-registry-digest', (await readJevRegistry()).digest, '--interactive']);
  await authorizeOperation(await prepareInit(args), args, ctx.interaction);
  ctx.bootstrapProjectId = (await readJevRegistry()).registry.projects.find(p => p.workspace.path === workspace).id;
  // Existing reviewed tool registrations may be reused. Supplied public descriptors use the same public writer.
  for (const name of ['python-tool', 'module-tool']) {
    const path = join(ctx.options['evidence-dir'], name + '.json');
    if (!existsSync(path)) continue;
    const args = parseRegistryArgs(['--workspace', workspace, '--record-kind', 'tool', '--record-file', path,
      '--expected-registry-digest', (await readJevRegistry()).digest, '--interactive']);
    await authorizeOperation(await prepareRegistration(args), args, ctx.interaction);
  }
}
