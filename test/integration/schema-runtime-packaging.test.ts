// Exercise persistence boundaries from the exact file set npm publishes, offline.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTemporaryHome } from '../helpers/temporary-home.mjs';
import { buildCliPackage } from '../../tools/release/build-cli-package.mjs';

const repo = resolve(import.meta.dirname, '../..');
let scratch: string;
let installed: string;
let project: string;
let env: NodeJS.ProcessEnv;
let cleanupHome: () => void;
function node(args: string[]) {
  return spawnSync(process.execPath, args, { cwd: project, env, encoding: 'utf8', input: '', timeout: 20_000 });
}
function cli(...args: string[]) {
  return node([join(installed, 'bin/aiwg.mjs'), 'checkpoint', ...args]);
}
function datasetProbe() {
  return node(['--input-type=module', '--eval', `
    import assert from 'node:assert/strict';
    const { DatasetBoundaryValidator, DATASET_CONTRACT_SCHEMA_ID } = await import(${JSON.stringify(pathToFileURL(join(installed, 'dist/src/dataset/schema-governance.js')).href)});
    const boundary = new DatasetBoundaryValidator();
    const entry = boundary.resolver.require(DATASET_CONTRACT_SCHEMA_ID);
    const binding = { id: entry.artifact.id, version: entry.artifact.version,
      digest: { algorithm: 'sha256', value: entry.digest.replace('sha256:', '') } };
    assert(boundary.validate('processing-plan', binding, {}).length > 0);
    for (const entry of boundary.resolver.list()) {
      assert(entry.artifact.authority.path);
    }
    console.log('dataset boundary constructed and rejects invalid records');
  `]);
}

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'aiwg-schema-installed-'));
  const home = createTemporaryHome('home-', scratch);
  cleanupHome = home.cleanup;
  env = { ...process.env, ...home.env, AIWG_LOG_DISABLE: '1', AIWG_NO_UPDATE_CHECK: '1',
    AIWG_ARTIFACTS_PATH: '', NO_COLOR: '1' };
  delete env.AIWG_ROOT;
  const packed = spawnSync('npm', ['pack', '--ignore-scripts', '--json', '--offline', '--pack-destination', scratch], {
    cwd: repo, env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 120_000,
  });
  expect(packed.status, packed.stderr).toBe(0);
  const info = JSON.parse(packed.stdout)[0];
  // npm already requires its archive reader: reuse it without an optional host tar tool.
  const npmCli = process.env.npm_execpath ?? realpathSync(join(dirname(process.execPath), 'npm'));
  const archive = createRequire(npmCli)('tar') as { x(options: { file: string; cwd: string }): Promise<void> };
  await archive.x({ file: join(scratch, info.filename), cwd: scratch });
  installed = join(scratch, 'package');
  // Reuse installed dependencies without copying checkout sources or installing over the network.
  symlinkSync(join(repo, 'node_modules'), join(installed, 'node_modules'), 'dir');
  project = join(scratch, 'project');
  mkdirSync(project);
  const git = spawnSync('git', ['init', '-q', project], { env, encoding: 'utf8', timeout: 10_000 });
  expect(git.status, git.stderr).toBe(0);
  expect(existsSync(join(installed, 'src/schema/catalog.ts'))).toBe(false);
  expect(existsSync(join(installed, 'test/unit/schema/validator.test.ts'))).toBe(false);
}, 150_000);
afterAll(() => {
  cleanupHome?.();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe('packed schema runtime (#4685)', () => {
  it('ships offline authorization proof and revocation authorities plus worker guards in the lightweight CLI', async () => {
    const stage = join(scratch, 'lightweight');
    await buildCliPackage({ outputDir: stage });
    expect(existsSync(join(stage, 'tools/cli/hook-admin-plan.mjs'))).toBe(true);
    symlinkSync(join(repo, 'node_modules'), join(stage, 'node_modules'), 'dir');
    const result = node(['--input-type=module', '--eval', `
      import assert from 'node:assert/strict';
      const { isEffectSchemaValid } = await import(${JSON.stringify(pathToFileURL(join(stage, 'dist/src/effects/schema.js')).href)});
      assert(isEffectSchemaValid('keyRevocation', {
        schemaVersion: 'aiwg.effect.key-revocation.v1', keyId: 'sha256:' + 'a'.repeat(64),
        identityId: 'synthetic', effectiveAt: '2026-12-01T00:00:00Z', reason: 'synthetic',
        scope: { assetTypes: ['authorization-grant'], namespaces: ['example/repo'], channels: ['standard'] }
      }));
      assert(!isEffectSchemaValid('keyRevocation', {}));
      assert(!isEffectSchemaValid('authorizationBundle', {}));
      const { verifyAuthorizationBundle } = await import(${JSON.stringify(pathToFileURL(join(stage, 'dist/src/effects/authorization-bundle-verifier.js')).href)});
      const bundle = ${readFileSync(join(repo, 'test/fixtures/effects/valid/bundle.complete.json'), 'utf8')};
      assert.equal(verifyAuthorizationBundle(bundle, bundle.trustRoot, '2026-09-24T10:00:02Z').exitCode, 0);
      const { workerAuthorizationEvidence } = await import(${JSON.stringify(pathToFileURL(join(stage, 'tools/ralph-external/lib/worker-authorization.mjs')).href)});
      assert.deepEqual(workerAuthorizationEvidence({}, {}), {});
      const { reserveShellWorkerCapture } = await import(${JSON.stringify(pathToFileURL(join(stage, 'tools/ralph-external/lib/worker-shell-capture.mjs')).href)});
      assert.equal(typeof reserveShellWorkerCapture, 'function');
      assert(!isEffectSchemaValid('roleBundle', {}));
      const { compileAccessRole } = await import(${JSON.stringify(pathToFileURL(join(stage, 'dist/src/roles/compile.js')).href)});
      for (const [kind, apiVersion] of [['OpsRole', 'ops.aiwg.io/v1'], ['WorkflowRole', 'workflow.aiwg.io/v1']]) {
        assert.equal(compileAccessRole(JSON.stringify({ apiVersion, kind, metadata: { name: 'research' }, spec: {
          description: 'Synthetic packaged role', tools: { allow: ['Read'], deny: ['Write'] },
          blast_radius_ceiling: 'low', gates: { required_for: ['low'] }, audit: { level: 'minimal' },
          restrictions: { read_only: true }
        } })).name, 'research');
      }
    `]);
    expect(result.status, result.stderr).toBe(0);
  });

  it.each([false, true])('creates and recovers checkpoint with handoff=%s', handoff => {
    const created = cli('create', ...(handoff ? ['--handoff'] : []), '--name', handoff ? 'handoff' : 'plain');
    expect(created.status, created.stderr).toBe(0);
    const id = created.stdout.trim();
    const recovered = cli('recover', id, '--json');
    expect(recovered.status, recovered.stderr).toBe(0);
    const record = JSON.parse(recovered.stdout);
    expect(record).toMatchObject({ id, artifacts: [], cwd: project });
    if (handoff) {
      expect(readFileSync(record.handoffPath, 'utf8')).toContain('## Scope and ownership');
      expect(cli('recover', id).stdout).toContain(readFileSync(record.nextSessionPromptPath, 'utf8'));
    }
    const filename = join(project, '.aiwg/checkpoints', handoff ? `${id}/checkpoint.json` : `${id}.json`);
    writeFileSync(filename, JSON.stringify({ ...record, createdAt: 'invalid' }));
    const rejected = cli('recover', id, '--json');
    expect(rejected.status).toBe(1);
    expect(rejected.stderr).toContain('Invalid checkpoint record:');
    writeFileSync(filename, JSON.stringify(record));
  });

  it('constructs DatasetBoundaryValidator from packaged authorities', () => {
    const result = datasetProbe();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('dataset boundary constructed');
  });

  it.each([
    ['schemas/artifacts/checkpoint-record.v1.schema.json', 'checkpoint'],
    ['schemas/dataset/dataset-contracts.v1.schema.json', 'dataset'],
  ])('fails closed when needed authority %s is absent or corrupt', (relative, caller) => {
    const filename = join(installed, relative);
    const bytes = readFileSync(filename, 'utf8');
    const probe = () => caller === 'checkpoint' ? cli('create') : datasetProbe();
    const message = caller === 'checkpoint' ? 'Invalid checkpoint schema catalog' : 'DATASET_SCHEMA_CATALOG_INVALID';
    try {
      rmSync(filename);
      const missing = probe();
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain(message);
      writeFileSync(filename, bytes);
      const catalogFile = join(installed, 'schemas/catalog/domains', caller === 'checkpoint' ? 'control-plane.json' : 'dataset.json');
      const catalogBytes = readFileSync(catalogFile, 'utf8');
      try {
        const manifest = JSON.parse(catalogBytes);
        const artifact = manifest.artifacts.find((item: { authority: { path: string } }) => item.authority.path === relative);
        artifact.digest = 'sha256:' + '0'.repeat(64);
        writeFileSync(catalogFile, JSON.stringify(manifest));
        const corrupt = probe();
        expect(corrupt.status).toBe(1);
        expect(corrupt.stderr).toContain(message);
      } finally { writeFileSync(catalogFile, catalogBytes); }
    } finally { writeFileSync(filename, bytes); }
  });
});
