// Headless CLI uses signed root transitions and rejects missing flag values without prompting.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authorizationCli } from '../../../src/config/authorization-cli.js';
import { authorizationPrincipals } from '../../../src/policy/authorization-operations.js';
import { LedgerSigningKey } from '../../../src/effects/keys.js';
import { authorizationRoot, installAuthorizationRoot, signedRoot } from '../../fixtures/effects/authorization-trust.js';
import { harness, testKey } from '../effects/helpers.js';

afterEach(() => vi.restoreAllMocks());

describe('authorization trust CLI', () => {
  it('lists principals, installs a narrower delegation and revokes a key through signed transitions', async () => {
    const h = harness();
    try {
      const output = vi.spyOn(console, 'log').mockImplementation(() => {});
      const root = authorizationRoot();
      const installed = await installAuthorizationRoot(h.dir, root, new Date().toISOString());
      await authorizationCli(['principals', '--target', h.dir, '--json'], h.dir);
      expect(JSON.parse(String(output.mock.calls.at(-1)![0]))).toMatchObject({ rootVersion: 1,
        principals: [{ id: 'root' }, { id: 'operator@example.test', delegations: [{ id: 'operator-standard' }] }] });
      const next = structuredClone(root); next.signed.version++;
      const child = structuredClone(next.signed.delegations[0]); child.id = 'narrow'; child.parent = 'operator-standard';
      child.authorizationScope!.repos = ['example/*']; next.signed.delegations.push(child);
      const candidate = join(h.dir, 'next.json'); await writeFile(candidate, signedRoot(next));
      await authorizationCli(['delegate', '--next-root-file', candidate, '--delegation-ref', 'narrow', '--target', h.dir], h.dir);
      expect(JSON.parse(String(output.mock.calls.at(-1)![0]))).toMatchObject({ operation: 'delegate', rootVersion: 2, reference: 'narrow' });
      next.signed.version++;
      const keyId = new LedgerSigningKey(testKey('a')).keyid;
      next.signed.revocations.push({ schemaVersion: 'aiwg.effect.key-revocation.v1', keyId, identityId: 'operator@example.test',
        effectiveAt: new Date().toISOString(), compromisedFrom: '2026-09-24T10:00:00Z', reason: 'Synthetic compromise', scope: root.signed.root.scope });
      await writeFile(candidate, signedRoot(next));
      await authorizationCli(['revoke-key', '--next-root-file', candidate, '--key-id', keyId, '--target', h.dir], h.dir);
      expect(JSON.parse(String(output.mock.calls.at(-1)![0]))).toMatchObject({ operation: 'revoke-key', rootVersion: 3, reference: keyId });
      expect((await authorizationPrincipals(h.dir)).revocations).toHaveLength(1);
      expect(JSON.parse(await readFile(installed.stateFile, 'utf8')).rootVersion).toBe(3);
    } finally { h.cleanup(); }
  });

  it.each([
    ['delegate'], ['delegate', '--next-root-file', 'next.json'], ['delegate', '--delegation-ref', 'd'],
    ['revoke-key'], ['revoke-key', '--next-root-file', 'next.json'], ['revoke-key', '--key-id', 'key'],
    ['delegate', '--next-root-file'], ['delegate', '--delegation-ref', '--json'],
    ['revoke-key', '--key-id'], ['revoke-key', '--next-root-file', '--json'],
    ['principals', 'operator'], ['principals', '--unknown', 'x'], ['principals', '--target'],
    ['delegate', '--delegation-ref', 'one', '--delegation-ref', 'two'], ['principals', '--json', '--json'],
  ])('rejects missing, positional, duplicate or unknown input: %j', async (...args) => {
    const h = harness();
    try { await expect(authorizationCli(args, h.dir)).rejects.toThrow(/required|Invalid authorization option/); }
    finally { h.cleanup(); }
  });

  it('refuses unsigned, wrong-reference, unchanged and rolled-back candidates without changing state', async () => {
    const h = harness();
    try {
      const root = authorizationRoot(); const installed = await installAuthorizationRoot(h.dir, root, new Date().toISOString());
      const state = await readFile(installed.stateFile, 'utf8'); const bytes = await readFile(installed.rootFile, 'utf8');
      const next = structuredClone(root); next.signed.version++;
      const child = structuredClone(next.signed.delegations[0]); child.id = 'child'; next.signed.delegations.push(child);
      const candidate = join(h.dir, 'next.json'); await writeFile(candidate, JSON.stringify(next));
      await expect(authorizationCli(['delegate', '--next-root-file', candidate, '--delegation-ref', 'child'], h.dir)).rejects.toThrow('threshold');
      await writeFile(candidate, signedRoot(next));
      await expect(authorizationCli(['delegate', '--next-root-file', candidate, '--delegation-ref', 'missing'], h.dir)).rejects.toThrow('Candidate must');
      await expect(authorizationCli(['delegate', '--next-root-file', candidate, '--delegation-ref', 'operator-standard'], h.dir)).rejects.toThrow('Candidate must');
      await expect(authorizationCli(['revoke-key', '--next-root-file', candidate, '--key-id', 'missing'], h.dir)).rejects.toThrow('Candidate must');
      next.signed.version = 1; await writeFile(candidate, signedRoot(next));
      await expect(authorizationCli(['delegate', '--next-root-file', candidate, '--delegation-ref', 'child'], h.dir)).rejects.toThrow('next version');
      expect(await readFile(installed.stateFile, 'utf8')).toBe(state); expect(await readFile(installed.rootFile, 'utf8')).toBe(bytes);
    } finally { h.cleanup(); }
  });
});
