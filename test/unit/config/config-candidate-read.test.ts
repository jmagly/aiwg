// An in-memory config passes the same checks as the file, without being written (#4980).
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { emptyConfig, readAiwgConfigCandidate } from '../../../src/config/aiwg-config.js';

let root: string;
beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'aiwg-config-candidate-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

it('returns null for a missing file but validates a candidate without writing it', async () => {
  expect(await readAiwgConfigCandidate(root)).toBeNull();
  expect(await readAiwgConfigCandidate(root, emptyConfig(['codex']))).toMatchObject({ providers: ['codex'] });
  expect(existsSync(path.join(root, '.aiwg'))).toBe(false);
});
it('rejects a candidate that the file reader would reject', async () => {
  const candidate = emptyConfig();
  candidate.authorization = { version: '1', default_effect: 'deny', resources: {}, permissions: {}, roles: {}, assignments: [], hitl: {} as never };
  await expect(readAiwgConfigCandidate(root, candidate)).rejects.toThrow('authorization.hitl');
});
