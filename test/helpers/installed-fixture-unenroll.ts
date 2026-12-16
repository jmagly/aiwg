// A6 child launcher removes synthetic authority through the real gated lifecycle owner.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
export async function installedFixtureUnenrollScript(root: string, installed: string) {
  const file = join(root, 'unenroll-fixture.mjs');
  const moduleUrl = (name: string) => JSON.stringify(pathToFileURL(join(installed, 'dist/src', name)).href);
  await writeFile(file, `
import ${moduleUrl('effects/host.js')};
import { readRegistry } from ${moduleUrl('effects/host-registry/store.mjs')};
import { registryKeysCommand } from ${moduleUrl('cli/handlers/effect-registry.js')};
const workspace = process.argv[2], view = await readRegistry();
const project = view.registry.projects.find(p => p.workspace.path === workspace);
if (!project) throw new Error('Synthetic project was not registered');
const result = await registryKeysCommand({cwd: workspace, args: ['keys','unenroll','--workspace',workspace,
  '--expected-registry-digest',view.digest,'--reason','remove synthetic authority','--interactive','--format','json']}, {}, {confirm: async () => {}});
if (result?.exitCode !== 0) throw new Error(result?.message);
const after = await readRegistry();
if (!after.registry.tombstones.some(t => t.id === project.id)) throw new Error('Identity tombstone missing');
`);
  return file;
}
