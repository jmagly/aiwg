import { appendFile, chmod, cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { workerConfigDigest } from '../../../src/config/aiwg-config.js';
import { WORKER_OPERATOR_APPROVAL } from '../../../src/models/provider-policy.js';
import { inspectWorkerInstallation } from '../../../src/models/worker-installation.mjs';
import { installedDriver } from '../../../tools/cli/worker-qualification.mjs';
import { workerResolutionFixture } from '../../fixtures/worker-resolution.js';
import { workerInstalledFixture } from '../../helpers/worker-installed-fixture.js';
import { writeExecutable } from '../../helpers/write-executable.js';

it('binds the compiled Antigravity model helper and package-local semver in the installation scope', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'aiwg-agy-qualification-'));
  try {
    vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'dist');
    const installed = await workerInstalledFixture(root);
    const models = path.join(installed, 'dist/src/models');
    const helper = path.join(models, 'antigravity-worker-model.js');
    // The fixture's top-level node_modules is a symlink outside the package.
    const semver = path.join(models, 'node_modules/semver');
    await cp('node_modules/semver', semver, { recursive: true });

    // Synthetic controls isolate the digest check from the bundled health-only status.
    const { snapshot } = workerResolutionFixture();
    const adapter = snapshot.registry.providers.codex.workerAdapter!;
    adapter.id = adapter.provider = 'antigravity';
    adapter.qualification.evidenceRef = WORKER_OPERATOR_APPROVAL;
    adapter.supportedVersions = adapter.invocationProfiles!['fixture-shell'].supportedVersions = '1.6.5';
    const trusted = await installedDriver(installed, adapter);
    expect(trusted.runtimeFiles).toEqual(expect.arrayContaining([
      helper, path.join(semver, 'index.js'), path.join(semver, 'functions/satisfies.js'),
    ]));
    for (const file of trusted.runtimeFiles) {
      if (file.startsWith(semver + path.sep)) await chmod(file, 0o644);
    }
    const executable = path.join(root, 'agy');
    await writeExecutable(executable, '#!/bin/sh\nexit 90\n');
    const cwd = path.join(root, 'workspace');
    await mkdir(cwd);
    const inspect = () => inspectWorkerInstallation({ getName: () => adapter.id }, {
      ...trusted, adapter, profile: 'fixture-shell', cliVersion: '1.6.5', executable, cwd,
      workerWritableRoots: [cwd], effectiveConfigDigest: workerConfigDigest(null), accountScope: 'synthetic',
      boundary: { kind: 'os', identity: 'fixture', digest: workerConfigDigest('fixture'), controls: [] },
    });
    const before = await inspect();
    await appendFile(helper, '\n// changed model mapping\n');
    const after = await inspect();
    expect(after.scopeDigest).not.toBe(before.scopeDigest);
    await appendFile(path.join(semver, 'functions/satisfies.js'), '\n// changed version check\n');
    expect((await inspect()).scopeDigest).not.toBe(after.scopeDigest);
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
