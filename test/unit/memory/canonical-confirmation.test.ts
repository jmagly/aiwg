import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CanonicalContextRepository,
  type CanonicalContextPreview,
  type CanonicalContextProposal,
} from '../../../src/memory/canonical-context.js';

let root: string;
let repository: CanonicalContextRepository;
type Confirmation = Parameters<CanonicalContextRepository['confirm']>[0];
const proposal: CanonicalContextProposal = {
  target: 'decision', key: 'storage', value: 'Actual proposed decision',
  sourceRef: 'decision.md', sourceDigest: null, reviewer: 'fixture-reviewer',
  reason: 'Reviewed fixture', scope: 'project', classification: 'internal',
  reviewAt: null, expiresAt: null,
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'aiwg-canonical-confirmation-'));
  for (const name of ['AIWG_ARTIFACTS_PATH', 'AIWG_PROJECT_ARTIFACTS_PATH', 'AIWG_PROJECT_AIWG_DIR']) {
    vi.stubEnv(name, undefined);
  }
  repository = new CanonicalContextRepository(root);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

function confirmation(operation: 'upsert' | 'revoke' | 'import'): Confirmation {
  if (operation === 'upsert') return { preview: repository.previewUpsert(proposal), proposal };
  const entryId = repository.confirm({ preview: repository.previewUpsert(proposal), proposal }).entryIds[0];
  if (operation === 'revoke') {
    const revoke = { entryId, reviewer: proposal.reviewer, reason: 'Withdrawn after review' };
    return { preview: repository.previewRevoke(entryId, revoke.reviewer, revoke.reason), revoke };
  }
  const source = join(root, 'source');
  mkdirSync(source);
  const origin = new CanonicalContextRepository(source);
  const imported = { ...proposal, value: 'Reviewed imported decision' };
  origin.confirm({ preview: origin.previewUpsert(imported), proposal: imported });
  const bundle = origin.export();
  return { preview: repository.previewImport(bundle, true), bundle, allowCrossWorkspace: true };
}

function receipts(): unknown[] {
  const directory = join(root, '.aiwg/context/compound-memory/receipts');
  return existsSync(directory)
    ? readdirSync(directory).sort().map(name => [name, readFileSync(join(directory, name), 'utf8')])
    : [];
}

// JSON object key order is not part of the reviewed content; array order is.
function reverseKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reverseKeys(item)]));
  }
  return value;
}

describe.each(['upsert', 'revoke', 'import'] as const)('canonical %s confirmation', operation => {
  it.each([
    'diff', 'conflicts', 'workspaceId', 'storeDigest', 'duplicate',
    'confirmationRequired', 'proposedEntryId', 'importCount', 'schemaVersion', 'extra',
  ] as const)('rejects a changed %s without changing state or receipts', field => {
    const input = confirmation(operation);
    const changed: Record<string, unknown> = { ...input.preview };
    if (field === 'diff') changed.diff = [{ ...input.preview.diff[0], after: 'Different displayed decision' }];
    if (field === 'conflicts') changed.conflicts = [{ entryId: 'changed', valueDigest: 'changed' }];
    if (field === 'workspaceId' || field === 'storeDigest') changed[field] = 'changed';
    if (field === 'duplicate') changed.duplicate = !input.preview.duplicate;
    if (field === 'confirmationRequired') changed.confirmationRequired = false;
    if (field === 'proposedEntryId') changed.proposedEntryId = 'changed';
    if (field === 'importCount') changed.importCount = input.preview.importCount + 1;
    if (field === 'schemaVersion') delete changed.schemaVersion;
    if (field === 'extra') changed.extra = 'unreviewed';
    const state = repository.read();
    const beforeReceipts = receipts();

    expect(() => repository.confirm({ ...input, preview: changed as unknown as CanonicalContextPreview }))
      .toThrow('confirmation requires the exact current canonical-context preview');
    expect(repository.read()).toEqual(state);
    expect(receipts()).toEqual(beforeReceipts);
    expect(existsSync(join(root, '.aiwg/context/compound-memory/.lock'))).toBe(false);
  });

  it('accepts the exact preview after a JSON round trip and reordered object keys', () => {
    const input = confirmation(operation);
    const transported = JSON.parse(JSON.stringify(reverseKeys(input.preview)));
    expect(repository.confirm({ ...input, preview: transported })).toMatchObject({
      operation, duplicate: false, revision: operation === 'upsert' ? 1 : 2,
    });
    const entries = Object.values(repository.read().entries);
    if (operation === 'upsert') expect(entries[0].value).toBe(proposal.value);
    if (operation === 'revoke') expect(entries[0].status).toBe('revoked');
    if (operation === 'import') expect(entries.some(entry => entry.value === 'Reviewed imported decision')).toBe(true);
  });

  it('replays a confirmed operation from JSON without another mutation or receipt', () => {
    const input = confirmation(operation);
    const receipt = repository.confirm(input);
    const state = repository.read();
    const beforeReceipts = receipts();
    const replay = JSON.parse(JSON.stringify(input));
    expect(new CanonicalContextRepository(root).confirm(replay)).toEqual({ ...receipt, duplicate: true });
    expect(repository.read()).toEqual(state);
    expect(receipts()).toEqual(beforeReceipts);
  });
});
