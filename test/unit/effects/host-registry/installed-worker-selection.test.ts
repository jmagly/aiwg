// Installed worker qualification signs through protected host metadata in the unshipped account harness.
import { it, expect } from 'vitest';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { doctorWorkerCliFixture } from '../../../helpers/doctor-worker-cli.js';
it('E4 installed worker qualification uses real registry selection and host generation checks', async () => {
  const f = await doctorWorkerCliFixture(true);
  try {
    const result = await f.run(['doctor', '--probe-workers', '--qualify', '--yes', '--json']);
    expect(result.code, result.stdout + result.stderr).toBe(0);
    const stored = JSON.parse(await readFile(join(f.config, 'worker-installations.json'), 'utf8'));
    expect(stored.registrations[0].signature).toBeDefined();
    const registry = JSON.parse(await readFile(join(f.config, 'security/key-registry.json'), 'utf8'));
    expect(registry.projects).toHaveLength(1);
    expect(registry.projects[0].workspace.path).toBe(f.project);
    expect(registry.providers[0].kind).toBe('file');
  } finally { await rm(f.root, { recursive: true, force: true }); }
}, 90000);
