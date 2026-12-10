#!/usr/bin/env node

import { chmod, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliToolFiles } from './cli-package-files.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..', '..');
const sourceDir = path.join(repoRoot, 'packages', 'cli');
const defaultOutputDir = path.join(repoRoot, 'dist', 'packages', 'cli');
const CALVER = /^(?:19|20)\d{2}\.(?:[1-9]|1[0-2])\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/;

function parseArgs(argv) {
  const outputIndex = argv.indexOf('--output');
  if (outputIndex === -1) return { outputDir: defaultOutputDir };
  const value = argv[outputIndex + 1];
  if (!value || value.startsWith('--')) throw new Error('--output requires a directory');
  return { outputDir: path.resolve(repoRoot, value) };
}

async function readJson(filename) {
  return JSON.parse(await readFile(filename, 'utf8'));
}

function sameRecord(left = {}, right = {}) {
  const entries = (value) => Object.entries(value).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries(left)) === JSON.stringify(entries(right));
}

export async function buildCliPackage({ outputDir = defaultOutputDir } = {}) {
  const core = await readJson(path.join(repoRoot, 'package.json'));
  const cli = await readJson(path.join(sourceDir, 'package.json'));

  if (cli.name !== '@aiwg/cli') throw new Error('packages/cli/package.json must name @aiwg/cli');
  if (!CALVER.test(core.version) || cli.version !== core.version) {
    throw new Error(`@aiwg/cli version ${cli.version ?? '<missing>'} must exactly match AIWG CalVer ${core.version ?? '<missing>'}`);
  }
  for (const key of ['dependencies', 'optionalDependencies']) {
    if (!sameRecord(cli[key], core[key])) {
      throw new Error(`@aiwg/cli ${key} must exactly match the root AIWG runtime set`);
    }
  }

  const required = [
    path.join(repoRoot, 'LICENSE'),
    path.join(repoRoot, 'THIRD_PARTY_NOTICES.md'),
    path.join(repoRoot, 'bin', 'aiwg.mjs'),
    path.join(repoRoot, 'dist', 'src', 'cli', 'router.js'),
    path.join(repoRoot, 'dist', 'src', 'api', 'index.js'),
    path.join(repoRoot, 'dist', 'src', 'api', 'index.d.ts'),
    path.join(repoRoot, 'dist', 'src', 'resources', 'index.js'),
    path.join(repoRoot, 'dist', 'src', 'resources', 'index.d.ts'),
    path.join(repoRoot, 'dist', 'src', 'artifacts', 'index-worker.mjs'),
    path.join(repoRoot, 'schemas', 'decision', 'DecisionJob.v1.schema.json'),
    path.join(repoRoot, 'schemas', 'dataset', 'dataset-contracts.v1.schema.json'),
    path.join(repoRoot, 'schemas', 'dataset', 'dataset-schema-governance.v1.schema.json'),
    path.join(repoRoot, 'schemas', 'dataset', 'run-ledger.v1.schema.json'),
    path.join(repoRoot, 'schemas', 'mission-v1.schema.json'),
    path.join(repoRoot, 'agentic', 'code', 'providers', 'capability-matrix.yaml'),
    path.join(repoRoot, 'agentic', 'code', 'providers', 'model-capabilities.v1.json'),
    path.join(repoRoot, 'agentic', 'code', 'providers', 'model-catalog.v1.json'),
    path.join(repoRoot, 'dist', 'src', 'process', 'bounded-child-process.mjs'),
    path.join(repoRoot, 'dist', 'src', 'process', 'signal-child.mjs'),
  ];
  for (const filename of required) await readFile(filename);

  await rm(outputDir, { recursive: true, force: true });
  await mkdir(path.join(outputDir, 'bin'), { recursive: true });
  await mkdir(path.join(outputDir, 'dist'), { recursive: true });
  await cp(path.join(repoRoot, 'dist', 'src'), path.join(outputDir, 'dist', 'src'), { recursive: true });
  await cp(
    path.join(repoRoot, 'agentic', 'code', 'providers', 'capability-matrix.yaml'),
    path.join(outputDir, 'dist', 'src', 'providers', 'capability-matrix.yaml'),
  );
  for (const filename of ['model-capabilities.v1.json', 'model-catalog.v1.json']) {
    await cp(
      path.join(repoRoot, 'agentic', 'code', 'providers', filename),
      path.join(outputDir, 'dist', 'src', 'models', filename),
    );
  }
  await mkdir(path.join(outputDir, 'agentic', 'code'), { recursive: true });
  await cp(
    path.join(repoRoot, 'agentic', 'code', 'providers'),
    path.join(outputDir, 'agentic', 'code', 'providers'),
    { recursive: true },
  );
  // Keep runtime defaults outside agentic/code/frameworks: that directory signals
  // a bundled corpus to setup, which must still refuse in the lightweight CLI.
  await cp(
    path.join(repoRoot, 'agentic/code/frameworks/sdlc-complete/config/models-v2.json'),
    path.join(outputDir, 'dist/src/models/models-v2.json'),
  );
  // External-plugin context bridges need the rubric template at deployment time.
  for (const source of cli.files.filter(file => file.startsWith('agentic/code/addons/aiwg-utils/rules/')
    || file === 'agentic/code/addons/aiwg-utils/templates/context/delegation-rubric.md'
    || file === 'agentic/code/addons/aiwg-utils/workflow/schemas/workflow-playbook.schema.json'
    || file.startsWith('agentic/code/addons/aiwg-hooks/'))) {
    await mkdir(path.dirname(path.join(outputDir, source)), { recursive: true });
    await cp(path.join(repoRoot, source), path.join(outputDir, source), { recursive: true });
  }
  await mkdir(path.join(outputDir, 'schemas'), { recursive: true });
  for (const filename of ['lib/runtime.mjs', 'lib/validator.mjs', 'schemas/flow-graph.schema.json']) {
    const source = path.join('agentic', 'code', 'addons', 'composition-engine', filename);
    await mkdir(path.dirname(path.join(outputDir, source)), { recursive: true });
    await cp(path.join(repoRoot, source), path.join(outputDir, source));
  }
  // Runtime schema authorities follow the package manifest, including directories.
  for (const source of cli.files.filter(file => file.startsWith('schemas/')
    && !['schemas/policy/OpsRole.v1.schema.json', 'schemas/policy/WorkflowRole.v1.schema.json'].includes(file))) {
    await mkdir(path.dirname(path.join(outputDir, source)), { recursive: true });
    await cp(path.join(repoRoot, source), path.join(outputDir, source), { recursive: true });
  }
  // Runtime access roles use the canonical metalanguages without shipping a framework corpus.
  for (const [kind, source] of [
    ['OpsRole', 'agentic/code/frameworks/ops-complete/schemas/metalanguage/ops-role.schema.json'],
    ['WorkflowRole', 'agentic/code/addons/aiwg-utils/workflow/schemas/workflow-role.schema.json'],
  ]) await cp(path.join(repoRoot, source), path.join(outputDir, 'schemas/policy', `${kind}.v1.schema.json`));
  // The package manifest is the sole tool inventory, including directory entries.
  for (const filename of cliToolFiles(repoRoot, cli.files)) {
    const destination = path.join(outputDir, filename);
    await mkdir(path.dirname(destination), { recursive: true });
    await cp(path.join(repoRoot, filename), destination);
  }
  await mkdir(path.join(outputDir, 'vscode-extension', 'schemas'), { recursive: true });
  await cp(path.join(repoRoot, 'vscode-extension', 'schemas', 'aiwg.config.v1.json'), path.join(outputDir, 'vscode-extension', 'schemas', 'aiwg.config.v1.json'));
  await cp(path.join(repoRoot, 'bin', 'aiwg.mjs'), path.join(outputDir, 'bin', 'aiwg.mjs'));
  await chmod(path.join(outputDir, 'bin', 'aiwg.mjs'), 0o755);
  await cp(path.join(repoRoot, 'LICENSE'), path.join(outputDir, 'LICENSE'));
  await cp(path.join(repoRoot, 'THIRD_PARTY_NOTICES.md'), path.join(outputDir, 'THIRD_PARTY_NOTICES.md'));
  await cp(path.join(sourceDir, 'README.md'), path.join(outputDir, 'README.md'));
  await writeFile(path.join(outputDir, 'package.json'), `${JSON.stringify(cli, null, 2)}\n`, 'utf8');

  return { outputDir, version: cli.version };
}

async function main() {
  const result = await buildCliPackage(parseArgs(process.argv.slice(2)));
  console.log(`Built @aiwg/cli ${result.version} at ${result.outputDir}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
