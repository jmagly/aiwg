// A synthetic installation proves only built package files and the runtime dependency closure are projected.
import { mkdtemp, mkdir, writeFile, readdir, rm, symlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { projectHostIsolationPackage } from '../../helpers/host-isolation-package.mjs';
const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'host-package-')); roots.push(root);
  const files: Record<string, string> = {
    'package.json': '{}', 'bin/aiwg.mjs': '// entry', 'dist/src/run.js': '// built',
    'dist/src/ignored.txt': 'ignored', 'dist/src/.git/config': 'synthetic',
    'schemas/example.json': '{}', '.git/config': 'synthetic', 'ignored.txt': 'ignored',
    'agentic/code/providers/model-catalog.v1.json': '{}', 'agentic/code/providers/model-capabilities.v1.json': '{}',
    'agentic/code/providers/capability-matrix.yaml': 'providers: {}',
    'node_modules/runtime/index.js': '// runtime', 'node_modules/runtime/.npmrc': 'synthetic',
    'node_modules/runtime/node_modules/dev/index.js': '// dev',
    'node_modules/dev/index.js': '// dev', 'node_modules/.bin/dev': '// dev',
    'node_modules/runtime/node_modules/nested/index.js': '// nested runtime',
    'package-lock.json': JSON.stringify({ packages: { '': {}, 'node_modules/runtime': {},
      'node_modules/runtime/node_modules/nested': {}, 'node_modules/dev': { dev: true },
      'node_modules/runtime/node_modules/dev': { dev: true }, 'node_modules/absent': { optional: true } } }),
  };
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), contents);
  }
  return root;
}
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
describe('sandbox package projection', () => {
  it('omits working tree metadata, ignored files, nested dev packages and npm credentials', async () => {
    const root = await fixture(), destination = join(root, 'projection');
    await projectHostIsolationPackage(root, destination);
    expect((await readdir(destination)).sort()).toEqual(['agentic', 'bin', 'dist', 'node_modules', 'package.json', 'schemas']);
    expect(await readdir(join(destination, 'dist/src'))).toEqual(['run.js']);
    expect(await readdir(join(destination, 'node_modules'))).toEqual(['runtime']);
    expect((await readdir(join(destination, 'node_modules/runtime'))).sort()).toEqual(['index.js', 'node_modules']);
    expect(await readdir(join(destination, 'node_modules/runtime/node_modules'))).toEqual(['nested']);
  });
  it('refuses symlinks instead of making external working files reachable', async () => {
    const root = await fixture(); await symlink(join(root, 'ignored.txt'), join(root, 'dist/src/link.js'));
    await expect(projectHostIsolationPackage(root, join(root, 'projection'))).rejects.toThrow('HOST_PACKAGE_SYMLINK_REFUSED');
  });
});
