// Review small byte changes without echoing large unchanged snapshots or silently truncating differences.
import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { installHostRegistryUnitAccount } from '../../../helpers/host-registry-account.mjs';
import { initializeSecurityDirectory } from '../../../../src/effects/host-registry/initialize.mjs';
import { digest } from '../../../../src/effects/host-registry/files.mjs';
import { policyRecaptureDiff } from '../../../../src/effects/host-registry/policy-recapture.js';
let home: string, security: string, restore: () => void;
beforeEach(() => {
  home = fs.mkdtempSync(join(tmpdir(), 'recapture-diff-')); restore = installHostRegistryUnitAccount(home, undefined, { allowTmpfs: true });
  security = initializeSecurityDirectory({}).security; fs.mkdirSync(join(security, 'policies'), { mode: 0o700 });
});
afterEach(() => { restore(); fs.rmSync(home, { recursive: true, force: true }); });
function material(before: Buffer, after: Buffer) {
  fs.writeFileSync(join(security, 'policies', digest(before).slice(7) + '.json'), before, { mode: 0o600 });
  return { before: { projects: [{ ceilingPreimages: [{ sourcePath: join(home, 'config'), digest: digest(before) }] }] },
    files: [{ path: join(home, 'config'), before: after, after }] } as any;
}
it('N4 displays exact changed bytes and offsets for a large config with a small change', () => {
  const prefix = '{"padding":"' + 'a'.repeat(20000) + '","enabled":';
  const before = Buffer.from(prefix + 'false}'), after = Buffer.from(prefix + 'true}');
  const diff = policyRecaptureDiff(material(before, after));
  expect(diff).toContain(`offset ${Buffer.byteLength(prefix)}`); expect(diff).toContain('66616c73'); expect(diff).toContain('747275'); expect(diff).toContain('2 unchanged trailing bytes');
  expect(diff).toContain(digest(before)); expect(diff).toContain(digest(after)); expect(diff.length).toBeLessThan(1024);
});
it('N4 refuses a review exceeding the output contract instead of truncating changed bytes', () => {
  expect(() => policyRecaptureDiff(material(Buffer.from('a'.repeat(20000)), Buffer.from('b'.repeat(20000))))).toThrow('RECAPTURE_DIFF_LIMIT');
});
