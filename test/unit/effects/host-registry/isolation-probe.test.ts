// The complete recorder probe must reject planted sandbox contamination before emitting assertions.
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { hostRegistryAccountHarness } from '../../../helpers/host-registry-account-bwrap.mjs';
import { directoryIdentity } from '../../../../src/effects/host-registry/identity.mjs';
import { hostIsolationProbe } from '../../../../tools/testing/host-isolation-probe.mjs';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
describe('recorded sandbox cleanliness', () => {
  it('asserts the clean projection and refuses every planted condition', async () => {
    const fixture = await hostRegistryAccountHarness(root);
    try {
      const identity = JSON.stringify(directoryIdentity(fixture.work));
      const clean = JSON.parse((await fixture.run(hostIsolationProbe, [identity])).stdout);
      expect(clean).toMatchObject({ environmentCleared: true, noRepositoryMetadata: true, noCredentials: true });
      expect(fixture.argv).not.toContain(root);
      expect(fixture.argv).not.toContain('/usr');
      for (const key of ['EXTRA', 'NPM_TOKEN']) {
        await expect(fixture.run(`process.env.${key}='synthetic';\n${hostIsolationProbe}`, [identity])).rejects.toThrow();
      }
      for (const mount of [fixture.package, fixture.work, fixture.home]) {
        for (const name of ['.git', '.npmrc', '.ssh', '.gnupg', '.config/gh', '.aws', '.docker/config.json', '.netrc']) {
          const path = join(mount, 'planted', name);
          await mkdir(dirname(path), { recursive: true }); await writeFile(path, 'synthetic');
          await expect(fixture.run(hostIsolationProbe, [identity]), name).rejects.toThrow();
          await rm(join(mount, 'planted'), { recursive: true, force: true });
        }
      }
    } finally { await fixture.cleanup(); }
  }, 150_000);
});
