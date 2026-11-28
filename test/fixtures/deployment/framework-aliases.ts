// Build a tiny offline framework corpus for public use/refresh alias regressions.
import fs from 'node:fs';
import path from 'node:path';
import { REGISTRY_ID_TO_USE_NAME, frameworkRegistryId } from '../../../src/config/framework-aliases.js';

export function writeAliasSources(root: string, source: string): void {
  const write = (file: string, value: string | object) => {
    const target = path.join(source, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  write('package.json', { name: 'aiwg', version: '2026.11.10', type: 'module' });
  fs.mkdirSync(path.join(source, '.git'));
  fs.cpSync(path.join(root, 'agentic/code/providers'), path.join(source, 'agentic/code/providers'), { recursive: true });
  fs.mkdirSync(path.join(source, 'agentic/code/extensions'), { recursive: true });
  for (const [id, name] of Object.entries(REGISTRY_ID_TO_USE_NAME)) {
    if (id !== frameworkRegistryId(id)) continue;
    const bundle = `agentic/code/frameworks/${id}`;
    write(`${bundle}/manifest.json`, { id, type: 'framework', name, version: '1.0.0',
      description: 'Synthetic alias regression framework', modeAliases: [name],
      entry: { agents: 'agents', skills: 'skills', rules: 'rules' } });
    write(`${bundle}/skills/${name}-probe/SKILL.md`,
      `---\nname: ${name}-probe\ndescription: Synthetic alias probe\nplatforms: [all]\nkernel: true\n---\nAlias probe.\n`);
  }
  write('agentic/code/addons/aiwg-utils/manifest.json', {
    id: 'aiwg-utils', name: 'Synthetic utilities', version: '1.0.0', core: true, autoInstall: true,
  });
  write('agentic/code/addons/aiwg-utils/skills/alias-kernel/SKILL.md',
    '---\nname: alias-kernel\ndescription: Synthetic kernel\nplatforms: [all]\nkernel: true\n---\nKernel probe.\n');
  fs.cpSync(path.join(root, 'tools'), path.join(source, 'tools'), { recursive: true });
  // Doctor dispatch is covered by refresh's own tests; deployment and verification stay real.
  write('tools/cli/doctor.mjs', "console.log('Synthetic alias fixture: doctor covered separately');\n");
  for (const name of ['bin', 'dist', 'src', 'node_modules', 'schemas', 'docs']) {
    fs.symlinkSync(path.join(root, name), path.join(source, name), 'dir');
  }
}
