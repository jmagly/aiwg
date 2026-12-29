// Qualification consults the same permanent tombstone check as adoption before creating anything.
import { afterEach, expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { authoringFixture } from '../../fixtures/effects/authorization-trust-authoring.js';
import { directoryIdentity } from '../../../src/effects/host-registry/identity.mjs';
import { objectDigest } from '../../../src/effects/host-registry/operation.js';
import { readJevRegistry } from '../../../src/effects/host-registry/store.mjs';
import { freshWorkspace } from '../../../tools/security/piv/qualification-account.mjs';
let h: ReturnType<typeof authoringFixture>;
afterEach(() => { vi.unstubAllEnvs(); h?.cleanup(); });
it.each(['path', 'physical-identity', 'tombstoned-id'])('refuses retired workspace by %s before any mutation', async mode => {
  h = authoringFixture(); vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
  const workspace = join(h.home, 'empty-retired'); mkdirSync(workspace, { mode: 0o700 });
  const identity = directoryIdentity(workspace), { path: _path, ...physical } = identity;
  const projectId = `project-${objectDigest(physical).slice(7, 62)}`;
  const record = structuredClone(h.registry.projects[0]); record.id = projectId;
  record.workspace = mode === 'tombstoned-id' ? record.workspace : { ...identity, path: mode === 'path' ? workspace : join(h.home, 'old-name') };
  const recordDigest = objectDigest(record);
  mkdirSync(join(h.security, 'retired'), { mode: 0o700 });
  writeFileSync(join(h.security, 'retired', recordDigest.slice(7) + '.json'), JSON.stringify(record), { mode: 0o600 });
  h.registry.tombstones.push({ kind: 'project', id: projectId, recordDigest, retiredAt: new Date().toISOString(), retirement: null } as any);
  h.save(); const bytes = (await readJevRegistry())!.bytes;
  await expect(freshWorkspace({ workspace, 'evidence-dir': h.staging })).rejects.toThrow('PROJECT_RETIRED');
  expect(readdirSync(workspace)).toEqual([]); expect((await readJevRegistry())!.bytes.equals(bytes)).toBe(true);
});
it('refuses an external artifact pointer before bootstrap mutates the workspace', async () => {
  h = authoringFixture(); vi.stubEnv('AIWG_RESOLVE_IMPL_FROM', 'src');
  const workspace = join(h.home, 'external'); mkdirSync(workspace, { mode: 0o700 });
  const pointer = join(workspace, '.aiwg-location'); writeFileSync(pointer, h.staging, { mode: 0o600 });
  await expect(freshWorkspace({ workspace, 'evidence-dir': h.staging })).rejects.toThrow('PIV_LOCAL_ARTIFACT_ROOT_REQUIRED');
  expect(readdirSync(workspace)).toEqual(['.aiwg-location']);
});
