#!/usr/bin/env node
import { readFile, mkdir, mkdtemp, writeFile, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const source = join(repoRoot, 'tools/release/mcpb');

/** Deliberately closed config surface: never add credential values to extension settings. */
export function validateManifest(manifest) {
  const fields = ['manifest_version', 'name', 'display_name', 'version', 'description', 'author', 'license', 'server', 'user_config', 'compatibility'];
  if (Object.keys(manifest).some(key => !fields.includes(key))) throw new Error('Unexpected MCPB manifest field');
  if (JSON.stringify(manifest.user_config) !== JSON.stringify({ AIWG_ROOT: {
    type: 'directory', title: 'AIWG installation directory',
    description: 'Absolute path to an installed AIWG package containing src/mcp/server.mjs and its runtime dependencies. This is a directory locator, never a credential.',
    required: true,
  } })) throw new Error('MCPB user_config must contain only the AIWG_ROOT directory locator');
  if (manifest.manifest_version !== '0.3' || manifest.name !== 'aiwg'
    || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(manifest.version)
    || JSON.stringify(manifest.server) !== JSON.stringify({
      type: 'node', entry_point: 'server/index.mjs', mcp_config: {
        command: 'node', args: ['${__dirname}/server/index.mjs'], env: { AIWG_ROOT: '${user_config.AIWG_ROOT}' },
      },
    })) throw new Error('Unexpected MCPB server contract');
}

export async function buildMcpb({ outputDir = join(repoRoot, 'dist/release') } = {}) {
  const manifest = JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8'));
  manifest.version = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8')).version;
  validateManifest(manifest);
  outputDir = resolve(outputDir);
  await mkdir(outputDir, { recursive: true });
  const stage = await mkdtemp(join(tmpdir(), 'aiwg-mcpb-'));
  const output = join(outputDir, `aiwg-${manifest.version}.mcpb`);
  try {
    await mkdir(join(stage, 'server'));
    await writeFile(join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    await copyFile(join(source, 'server/index.mjs'), join(stage, 'server/index.mjs'));
    await copyFile(join(source, 'README.md'), join(stage, 'README.md'));
    await copyFile(join(repoRoot, 'LICENSE'), join(stage, 'LICENSE'));
    execFileSync('python3', [join(repoRoot, 'tools/release/pack-mcpb.py'), stage, output], { timeout: 30_000, killSignal: 'SIGKILL', stdio: 'pipe' });
    return { output, manifest };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== '--out')) throw new Error('Usage: build-mcpb.mjs [--out DIRECTORY]');
  buildMcpb({ outputDir: args[1] }).then(({ output }) => console.log(output)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
