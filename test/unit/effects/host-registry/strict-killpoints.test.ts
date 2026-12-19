// Real SIGKILL exercises the existing registry journal before any strict-format grant is written.
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { childTempEnv } from '../../../helpers/child-temp-env.mjs';
import { strictEnrollmentFixture } from '../../../fixtures/effects/strict-enrollment.js';
import { objectDigest } from '../../../../src/effects/host-registry/operation.js';
import { parseRegistryArgs } from '../../../../src/effects/host-registry/arguments.js';
import { resumeHostOperation } from '../../../../src/effects/host-registry/recovery.js';
import { readRegistry } from '../../../../src/effects/host-registry/store.mjs';
import type { HostJournal } from '../../../../src/effects/host-registry/schema-types.js';
let h: Awaited<ReturnType<typeof strictEnrollmentFixture>>;
beforeEach(async () => { h = await strictEnrollmentFixture(); vi.stubEnv('AIWG_CONFIG', join(h.home, '.config/aiwg')); });
afterEach(() => { vi.unstubAllEnvs(); h.cleanup(); });
it.each(['prepared', 'registry', 'committed', 'cleared'])('SIGKILL at %s resumes the exact policy/tuple/floors before first v3 issuance', async point => {
  const prepared = await h.prepare(), { plan } = prepared;
  const journal: HostJournal = { schemaVersion: 'aiwg.host-key-transaction.v1', id: `tx-${plan.attemptId}`, projectId: plan.projectId,
    operation: 'enroll', phase: 'prepared', registryBefore: plan.registryBefore, registryAfter: plan.registryAfter,
    revisionBefore: prepared.view!.registry.revision, revisionAfter: prepared.registry.revision,
    acceptedBefore: plan.acceptedBefore, acceptedAfter: plan.acceptedAfter, plan, createdAt: plan.createdAt, files: [],
    authorization: { method: 'terminal', planDigest: objectDigest(plan), receiptEffectIds: [], at: new Date().toISOString() } };
  expect(prepared.files).toEqual([]);
  const input = join(h.home, 'strict-kill-input.json');
  writeFileSync(input, JSON.stringify({ registry: prepared.registry, journal, snapshotContents: {} }), { mode: 0o600 });
  const child = spawnSync(process.execPath, [new URL('../../../fixtures/host-registry/transaction-crash.mjs', import.meta.url).pathname, h.home, input, point],
    { env: childTempEnv(), cwd: h.home, timeout: 15000, encoding: 'utf8' });
  expect(child.stderr).toBe(''); expect(child.signal).toBe('SIGKILL');
  expect(existsSync(join(h.ledger.paths().segments, 'cli.jsonl'))).toBe(false);
  if (point !== 'cleared') await expect(readRegistry()).rejects.toMatchObject({ code: 'HOST_TRANSACTION_PENDING' });
  await resumeHostOperation(parseRegistryArgs(['--workspace', h.workspace, '--retry', '--transaction-id', journal.id, '--interactive']), { confirm: async () => {} });
  const project = (await readRegistry()).registry.projects[0];
  expect(project.approvalPolicy).toBe('strict-independent');
  expect(project.formatFloors.every(floor => floor.minimumGrantVersion === 3 && floor.v3RecordVersion === 2 && floor.minimumBundleVersion === 2)).toBe(true);
  expect(project.approvals[0].publicSpkiDer).toBe(h.approvalKey.publicKey);
  expect(existsSync(join(h.ledger.paths().segments, 'cli.jsonl'))).toBe(false);
});
