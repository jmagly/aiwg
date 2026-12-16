// Prevent registry-location and legacy test-key dependencies escaping the account harness.
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
const testRoot = fileURLToPath(new URL('../../../', import.meta.url));
const harnessFiles = new Set(['helpers/host-registry-account.mjs', 'helpers/host-registry-account-bwrap.mjs']);
const gates = JSON.parse(readFileSync(new URL('../../../fixtures/host-registry/migration-gates.json', import.meta.url), 'utf8')).files as Array<{path: string; digest: string; reason: string; consumers?: Array<{path: string; digest: string}>}>;
const legacyEnv = ['AIWG', 'EFFECT', 'LEDGER', 'TEST', 'KEY'].join('_');
const legacyConstant = ['LEDGER', 'TEST', 'KEY', 'ENV'].join('_');
const legacyProvider = ['environment', 'TestKeyProvider'].join('');
function violations(source: string) {
  const reasons: string[] = [];
  if ([legacyEnv, legacyConstant, legacyProvider].some(name => source.includes(name))) reasons.push('legacy environment key outside account harness');
  if (/\/(?:home|Users)\/[^\s'"`]+\/\.config\/aiwg\/security\/key-registry\.json/.test(source)
    || /(?:userInfo\(\)\.homedir|os\.homedir\(\))[\s\S]{0,160}key-registry\.json/.test(source)) reasons.push('real account registry location outside account harness');
  return reasons;
}
function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? files(path) : /\.(?:[cm]?[jt]sx?)$/.test(entry.name) ? [path] : [];
  });
}
describe('isolated-account migration guard', () => {
  it('detects old environment-key and real-registry references', () => {
    expect(violations(`stubEnv('${legacyEnv}', seed)`)).toHaveLength(1);
    expect(violations(`import { ${legacyConstant}, ${legacyProvider} } from 'keys'`)).toHaveLength(1);
    expect(violations("readFile('/home/synthetic/.config/aiwg/security/key-registry.json')")).toHaveLength(1);
    expect(violations("join(fixtureHome, '.config/aiwg/security/key-registry.json')")).toEqual([]);
  });
  it('keeps every test file free of real-registry and old test-key paths outside the harness', () => {
    expect(new Set(gates.map(gate => gate.path)).size).toBe(gates.length);
    expect(gates.map(gate => gate.path)).toEqual(['unit/effects/host-registry/packaged-upgrade-real-account.test.ts']);
    const found = files(testRoot).flatMap(path => {
      const name = relative(testRoot, path);
      if (harnessFiles.has(name) || path === fileURLToPath(import.meta.url)) return [];
      const source = readFileSync(path, 'utf8');
      const gate = gates.find(item => item.path === name);
      if (gate) {
        expect(gate.reason).toContain('disposable OS account');
        expect(source).toContain('AIWG_DISPOSABLE_ACCOUNT_GATE');
        expect(violations(source)).toEqual([]);
        expect(`sha256:${createHash('sha256').update(source).digest('hex')}`).toBe(gate.digest);
        return []; // A6: the sole named packaged-upgrade real-account gate.
      }
      return violations(source).map(reason => `${name}: ${reason}`);
    });
    expect(found, 'Migrate these files to the isolated-account/provider harness; retain only the digest-pinned A6 packaged-upgrade gate.').toEqual([]);
  });
});
