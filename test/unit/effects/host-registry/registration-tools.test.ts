// Native source registration checks root-owned pinned closures before accepting tools.
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { runtime } from '../../../../src/effects/host-registry/runtime.mjs';
import { digest } from '../../../../src/effects/host-registry/files.mjs';
import { assertRegistrationTool } from '../../../../src/effects/host-registry/registration-tools.js';

let directory: string, restore: () => void;
beforeEach(() => {
  directory = fs.mkdtempSync(join(tmpdir(), 'registration-tools-'));
  const previous = runtime.fs;
  const rootOwned = (stat: fs.Stats) => new Proxy(stat, { get(value, key) {
    if (key === 'uid') return 0;
    if (key === 'mode' && value.isDirectory()) return value.mode & ~0o022;
    const field = Reflect.get(value, key); return typeof field === 'function' ? field.bind(value) : field;
  } });
  // Model a root-owned product installation without changing real host files or ownership.
  runtime.fs = { ...previous, lstatSync: (path: string) => rootOwned(fs.lstatSync(path)), statSync: (path: string) => rootOwned(fs.statSync(path)) };
  restore = () => { runtime.fs = previous; };
});
afterEach(() => { restore(); fs.rmSync(directory, { recursive: true, force: true }); });
it.each(['op', 'bw', 'systemd-creds'].flatMap(name => ['valid', 'writable', 'digest', 'dependency', 'owner', 'mode', 'symlink'].map(fault => ({ name, fault })) ))(
  'N2 native $name registration checks $fault closure', ({ name, fault }) => {
    const path = join(directory, name), dependency = join(directory, 'dependency');
    fs.writeFileSync(path, 'synthetic-product', { mode: 0o700 }); fs.writeFileSync(dependency, 'pinned-data', { mode: 0o600 });
    const tool = { id: 'product', path, version: 'fixture', ownerUid: 0, mode: 0o700, digest: digest(fs.readFileSync(path)),
      dependencies: [{ path: dependency, digest: digest(fs.readFileSync(dependency)) }] };
    if (fault === 'writable') { fs.chmodSync(path, 0o720); tool.mode = 0o720; }
    if (fault === 'digest') fs.writeFileSync(path, 'changed-product');
    if (fault === 'dependency') fs.writeFileSync(dependency, 'changed-data');
    if (fault === 'owner') tool.ownerUid = 1;
    if (fault === 'mode') tool.mode = 0o500;
    if (fault === 'symlink') { fs.renameSync(path, path + '.old'); fs.symlinkSync(path + '.old', path); }
    if (fault === 'valid') expect(() => assertRegistrationTool(tool)).not.toThrow();
    else expect(() => assertRegistrationTool(tool)).toThrow(/NATIVE_TOOL_/);
  });
it.each(['security', 'secret-tool'])('N2 checks a plugin named %s as a process helper outside the OS helper path', name => {
  const path = join(directory, name), bytes = Buffer.from([0x7f, 0x45, 0x4c, 0x46]); fs.writeFileSync(path, bytes, { mode: 0o700 });
  expect(() => assertRegistrationTool({ id: 'plugin', path, version: 'fixture', ownerUid: fs.statSync(path).uid,
    mode: 0o700, digest: digest(bytes), dependencies: [] })).not.toThrow();
});
