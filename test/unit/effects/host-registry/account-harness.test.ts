import { describe, expect, it } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostRegistryAccountHarness } from '../../../helpers/host-registry-account-bwrap.mjs';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
describe('isolated passwd account (real bwrap, no account-location override)', () => {
  it('uses fixture passwd home, ignores hostile HOME/XDG and permits absent-registry Jev', async () => {
    const fixture = await hostRegistryAccountHarness(root);
    try {
      const result = await fixture.run(`
        import os from 'node:os'; import fs from 'node:fs';
        import { readJevRegistry } from '/package/dist/src/effects/host-registry/store.mjs';
        process.env.HOME='/real-home-forbidden'; process.env.XDG_CONFIG_HOME='/project-config';
        const a=os.userInfo();
        const absent=await readJevRegistry();
        console.log(JSON.stringify({home:a.homedir, absent, realHome:fs.existsSync('/home/roctinam'), sockets:fs.existsSync('/run/user/'+a.uid+'/bus')}));
      `);
      expect(JSON.parse(result.stdout)).toEqual({ home: '/fixture-home', absent: null, realHome: false, sockets: false });
      expect(fixture.argv).toContain('--disable-userns');
      expect(fixture.argv).toContain('--unshare-all');
    } finally { await fixture.cleanup(); }
  });
  it('refuses registry identity inside an unprivileged user namespace', async () => {
    const fixture = await hostRegistryAccountHarness(root);
    try {
      const security = join(fixture.home, '.config/aiwg/security'); await mkdir(security, { recursive: true, mode: 0o700 });
      await writeFile(join(security, 'key-registry.json'), JSON.stringify({ schemaVersion: 'aiwg.host-key-registry.v1', revision: 1, tools: [], credentialInputs: [], providers: [], projects: [], jevRefusals: [], tombstones: [] }), { mode: 0o600 });
      const result = await fixture.run(`import {readRegistry} from '/package/dist/src/effects/host-registry/store.mjs';
        try { await readRegistry(); process.exitCode=1; } catch (error) { console.log(error.message); }`);
      expect(result.stdout).toContain("The registry can't be checked inside a user namespace");
    } finally { await fixture.cleanup(); }
  });
});
