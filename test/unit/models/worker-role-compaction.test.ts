// Complete subtree proofs include nonexistent future paths. Real bwrap confirms
// that compact writable grants create only in-scope files; the repo check is read-only.
import { mkdtemp, mkdir, writeFile, rm, symlink, link } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { roleWorkspaceGrants, roleRuntimeGrants, roleSystemGrants, roleSocketMasks } from '../../../tools/ralph-external/lib/worker-role-grants.mjs';
import { wrapBwrapVerification } from '../../../tools/ralph-external/lib/verification-bwrap.mjs';
import { requireRoleIsolation } from '../../../tools/ralph-external/lib/worker-role-boundary.mjs';
import { launchRoleBwrap } from '../../../tools/ralph-external/lib/worker-role-exec.mjs';
import { payloadDigest } from '../../../src/effects/identity.js';
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function fixture(cwd?: string, sandbox = 'workspace-write', forbidden: string[] = [], allowed = ['docs/**']) {
  const root = await mkdtemp(join(tmpdir(), 'role-compact-')); roots.push(root);
  cwd ??= root;
  const briefPath = join(root, 'brief.md');
  await writeFile(briefPath, `---\nallowedPaths: ${JSON.stringify(allowed)}\nforbiddenPaths: ${JSON.stringify(forbidden)}\nscopePolicy: reject\n---\nOffline`);
  return { cwd, briefPath, finalPath: join(root, 'final'), accessRole: { name: 'ops', bundlePath: join(root, 'bundle') },
    permissions: { sandbox, allowedPaths: allowed, inheritedAllowedPaths: undefined as string[] | undefined } };
}
async function boundary(context: any, script: string) {
  const start = performance.now();
  const workspace = await roleWorkspaceGrants(context);
  const runtime = await roleRuntimeGrants(process.execPath);
  const grants = [...await roleSystemGrants(), ...workspace.grants, ...runtime.grants];
  const sockets = await roleSocketMasks(grants);
  const argv = wrapBwrapVerification([process.execPath, '-e', script, context.cwd], { cwd: context.cwd, home: homedir(),
    roleProfile: { grants, directories: workspace.directories, sockets, hidden: context.hiddenAuthorityPaths,
      environment: { HOME: homedir(), PATH: '/usr/bin:/bin' }, denyNetwork: true } });
  const bytes = Buffer.from(argv.slice(1).join('\0') + '\0'), path = context.finalPath + '.args';
  await writeFile(path, bytes);
  const preparationMs = performance.now() - start;
  const result = await new Promise<number | null>((resolve, reject) => {
    const child = launchRoleBwrap(path, payloadDigest(bytes)); child.once('error', reject); child.once('close', resolve);
  });
  expect(result).toBe(0);
  return { grants: workspace.grants, arguments: argv.indexOf('--') - 1, preparationMs };
}
describe('role subtree grant proof', () => {
  it.each(['docs/future/private/**', 'docs/**/secret?', '**/.env', 'docs/private'])('does not combine directories that could admit future forbidden paths: %s', async forbidden => {
    const context = await fixture(undefined, 'workspace-write', [forbidden]);
    await mkdir(join(context.cwd, 'docs')); await writeFile(join(context.cwd, 'docs/a'), 'a');
    expect((await roleWorkspaceGrants(context)).grants).toEqual([{ source: join(context.cwd, 'docs/a'), target: join(context.cwd, 'docs/a'), writable: true }]);
  });
  it('retains independent allowed and inherited ceilings and refuses irregular subtrees', async () => {
    const context = await fixture(); await mkdir(join(context.cwd, 'docs/clean'), { recursive: true });
    await writeFile(join(context.cwd, 'docs/clean/a'), 'a');
    expect((await roleWorkspaceGrants(context)).grants[0].source).toBe(join(context.cwd, 'docs'));
    for (const kind of ['symlink', 'hardlink']) {
      const alias = join(context.cwd, 'docs/alias');
      if (kind === 'symlink') await symlink('/outside', alias);
      else await link(join(context.cwd, 'docs/clean/a'), alias);
      const grants = (await roleWorkspaceGrants(context)).grants;
      expect(grants.some((g: any) => g.source === join(context.cwd, 'docs'))).toBe(false);
      await rm(alias);
    }
    context.permissions.inheritedAllowedPaths = ['docs/clean/a'];
    expect((await roleWorkspaceGrants(context)).grants[0].source).toBe(join(context.cwd, 'docs/clean/a'));
  });
});
let unavailable = '';
try { requireRoleIsolation('compaction'); } catch (error) { unavailable = String(error); }
describe.skipIf(Boolean(unavailable))('real compact workspace boundary', () => {
  it('keeps existing hidden config unreadable and unwritable with a broad writable workspace', async () => {
    const context = await fixture(undefined, 'workspace-write', [], ['**']);
    await mkdir(join(context.cwd, '.aiwg')); await mkdir(join(context.cwd, 'docs'));
    await writeFile(join(context.cwd, '.aiwg/aiwg.config'), '{}');
    await writeFile(join(context.cwd, '.aiwg-location'), '.aiwg\n');
    await writeFile(join(context.cwd, 'docs/a'), 'ordinary');
    const measured = await boundary({ ...context, hiddenAuthorityPaths: [join(context.cwd, '.aiwg/aiwg.config'), join(context.cwd, '.aiwg-location')] },
      `const fs=require('node:fs'),assert=require('node:assert/strict'),root=process.argv[1];
      fs.writeFileSync(root+'/docs/new','allowed');
      for (const name of ['.aiwg/aiwg.config','.aiwg-location']) {
        assert.throws(()=>fs.readFileSync(root+'/'+name));
        assert.throws(()=>fs.writeFileSync(root+'/'+name,'denied'));
        assert.throws(()=>fs.writeFileSync(root+'/'+name+'/new','denied'));
        assert.throws(()=>fs.chmodSync(root+'/'+name,0o700));
        assert.throws(()=>fs.renameSync(root+'/'+name,root+'/'+name+'.moved'));
      }`);
    expect(measured.grants).toEqual([{ source: join(context.cwd, 'docs'), target: join(context.cwd, 'docs'), writable: true }]);
  });
  it('supports more than 5,000 writable files and creates in-scope files while refusing future excluded paths', async () => {
    const context = await fixture(undefined, 'workspace-write', ['docs/private/**']);
    await mkdir(join(context.cwd, 'docs/public'), { recursive: true });
    for (let i = 0; i < 5100; i++) await writeFile(join(context.cwd, 'docs/public', `file-${i}`), 'fixture');
    const measured = await boundary(context, `const fs=require('node:fs'),assert=require('node:assert/strict'),root=process.argv[1];
      assert.equal(fs.readdirSync(root+'/docs/public').length,5100);
      fs.writeFileSync(root+'/docs/public/new','allowed');
      assert.throws(()=>fs.mkdirSync(root+'/docs/private')); assert.throws(()=>fs.writeFileSync(root+'/outside','denied'));`);
    expect(measured.grants).toEqual([{ source: join(context.cwd, 'docs/public'), target: join(context.cwd, 'docs/public'), writable: true }]);
    expect(measured.arguments).toBeLessThan(8900);
    console.log(JSON.stringify({ fixture: '5100 writable files', ...measured }));
  }, 120000);
  it('prepares and reads this repository with src/**, test/** and docs/** read-only', async () => {
    const context = await fixture(resolve('.'), 'read-only', [], ['src/**', 'test/**', 'docs/**']);
    const measured = await boundary(context, `const fs=require('node:fs'),assert=require('node:assert/strict'),root=process.argv[1];
      for(const dir of ['src','test','docs']) assert(fs.readdirSync(root+'/'+dir).length>0);
      assert.throws(()=>fs.writeFileSync(root+'/src/__role_readonly_probe__','denied'));`);
    expect(measured.arguments).toBeLessThan(8900);
    console.log(JSON.stringify({ fixture: 'repository read-only src/test/docs', ...measured }));
  }, 120000);
});
