// Synthetic filesystem fixtures exercise the exact cleanliness function embedded in the sandbox probe.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import Ajv from 'ajv/dist/2020.js';
import formats from 'ajv-formats';
import { assertSandboxCleanliness } from '../../../tools/testing/host-isolation-cleanliness.mjs';
import { hostIsolationProbe } from '../../../tools/testing/host-isolation-probe.mjs';
const environment = { PATH: '/usr/bin', LC_ALL: 'C', PWD: '/workspace' };
const roots: string[] = [];
function fixture() {
  const root = fs.mkdtempSync(join(tmpdir(), 'host-cleanliness-')); roots.push(root);
  for (const path of ['package', 'workspace', 'fixture-home']) fs.mkdirSync(join(root, path));
  return root;
}
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
describe('sandbox cleanliness probe', () => {
  it('embeds the tested assertions and accepts only the exact environment', () => {
    expect(hostIsolationProbe).toContain(assertSandboxCleanliness.toString());
    expect(assertSandboxCleanliness(assert, fs, environment, [fixture()])).toEqual({
      environmentCleared: true, noRepositoryMetadata: true, noCredentials: true,
    });
  });
  it.each(['EXTRA', 'HOME', 'NODE_OPTIONS', 'NPM_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'API_KEY'])('refuses planted environment key %s', key => {
    expect(() => assertSandboxCleanliness(assert, fs, { ...environment, [key]: 'synthetic' }, [fixture()])).toThrow(
      /TOKEN|SECRET|API_KEY/.test(key) ? 'credential-shaped environment key' : 'environment allowlist mismatch');
  });
  it('refuses changed allowlisted values', () => {
    expect(() => assertSandboxCleanliness(assert, fs, { ...environment, PATH: '/untrusted' }, [fixture()])).toThrow('environment allowlist mismatch');
  });
  it.each(['package/.git', 'workspace/nested/.git', 'fixture-home/.git'])('refuses planted metadata %s', path => {
    const root = fixture(); fs.mkdirSync(join(root, path), { recursive: true });
    expect(() => assertSandboxCleanliness(assert, fs, environment, [root])).toThrow('repository metadata reachable');
  });
  it.each(['.npmrc', '.ssh', '.gnupg', '.config/gh', '.aws', '.docker/config.json', '.netrc'])('refuses planted credential %s at every fixture mount', path => {
    for (const mount of ['package', 'workspace', 'fixture-home']) {
      const root = fixture(), planted = join(root, mount, 'nested', path);
      fs.mkdirSync(dirname(planted), { recursive: true }); fs.writeFileSync(planted, 'synthetic');
      expect(() => assertSandboxCleanliness(assert, fs, environment, [root])).toThrow('credential path reachable');
    }
  });
  it('follows aliases and checks forbidden dangling symlink names', () => {
    const root = fixture(), target = fixture(); fs.writeFileSync(join(target, '.netrc'), 'synthetic');
    fs.symlinkSync(target, join(root, 'package', 'alias'));
    expect(() => assertSandboxCleanliness(assert, fs, environment, [root])).toThrow('credential path reachable');
    fs.unlinkSync(join(root, 'package', 'alias')); fs.symlinkSync('/missing-synthetic', join(root, 'workspace', '.git'));
    expect(() => assertSandboxCleanliness(assert, fs, environment, [root])).toThrow('repository metadata reachable');
  });
  it.each(['environmentCleared', 'noRepositoryMetadata', 'noCredentials'])('requires asserted %s in success records', field => {
    const ajv = new Ajv({ strict: true }); formats(ajv);
    const validate = ajv.compile(JSON.parse(fs.readFileSync('schemas/effects/HostIsolationQualification.v1.schema.json', 'utf8')));
    const record = JSON.parse(fs.readFileSync('test/fixtures/host-registry/isolation-qualification/valid-shape-only-success.json', 'utf8'));
    expect(validate(record)).toBe(true);
    record.assertions[field] = false; expect(validate(record)).toBe(false);
    delete record.assertions[field]; expect(validate(record)).toBe(false);
  });
});
