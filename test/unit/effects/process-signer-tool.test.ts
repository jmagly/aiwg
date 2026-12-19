// T07: trust the protected closure, never a changed pathname or writable helper.
import { beforeEach, afterEach, expect, it } from 'vitest';
import { chmodSync, mkdirSync, copyFileSync, readFileSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assertProcessSignerTool } from '../../../src/effects/process-signer-tool.js';
import { processSignerProvider } from '../../../src/effects/process-signer.js';
import { processFixture, fileDigest } from './process-signer-helpers.js';
let fixture: ReturnType<typeof processFixture>;
beforeEach(() => { fixture = processFixture(); });
afterEach(() => { fixture.cleanup(); });
it('accepts the exact pinned executable and dependency bytes', () => { expect(() => assertProcessSignerTool(fixture.tool)).not.toThrow(); });
it.each(['writable', 'hash', 'symlink', 'parent-symlink', 'owner', 'mode'])('refuses %s closure changes', mode => {
  const path = fixture.tool.dependencies[0].path;
  if (mode === 'writable') chmodSync(path, 0o666);
  if (mode === 'hash') writeFileSync(path, readFileSync(path, 'utf8') + '\n//changed\n');
  if (mode === 'symlink') { renameSync(path, path + '.old'); symlinkSync(path + '.old', path); }
  if (mode === 'parent-symlink') {
    const folder = join(fixture.directory, 'test/fixtures/effects'); renameSync(folder, folder + '.old'); symlinkSync(folder + '.old', folder);
  }
  if (mode === 'owner') fixture.tool.ownerUid = -1;
  if (mode === 'mode') fixture.tool.mode = 0o777;
  expect(() => assertProcessSignerTool(fixture.tool)).toThrow(/PROCESS_SIGNER_TOOL/);
});
it('refuses a writable executable even with the right digest', () => {
  const executable = join(fixture.directory, 'node'); copyFileSync(fixture.tool.path, executable); chmodSync(executable, 0o777);
  expect(() => assertProcessSignerTool({ ...fixture.tool, path: executable, digest: fileDigest(executable), mode: 0o777 })).toThrow('UNSAFE');
});
it('rechecks dependencies immediately before sign dispatch', async () => {
  const signer = await fixture.provider().load();
  try {
    unlinkSync(fixture.fixture); symlinkSync('/dev/null', fixture.fixture);
    await expect(signer.sign(Buffer.from('x'))).rejects.toThrow('UNSAFE');
  } finally { await signer.dispose(); }
});
it('refuses interactive plugins before any helper is started', async () => {
  await expect(processSignerProvider({ ...fixture.record(), interaction: 'required' }, { tool: fixture.tool }).load()).rejects.toThrow('INTERACTION_REQUIRED');
});

it.each([0o720, 0o702])('refuses a writable directory ancestor of the executable (%i)', mode => {
  const ancestor = join(fixture.directory, 'unsafe'), bin = join(ancestor, 'bin');
  mkdirSync(bin, { recursive: true, mode: 0o700 });
  const executable = join(bin, 'node'); copyFileSync(fixture.tool.path, executable); chmodSync(executable, 0o700);
  chmodSync(ancestor, mode);
  expect(() => assertProcessSignerTool({ ...fixture.tool, path: executable, ownerUid: statSync(executable).uid, digest: fileDigest(executable), mode: 0o700 }))
    .toThrow('PROCESS_SIGNER_TOOL_UNSAFE');
});
it('refuses shebang executables with instructions to register the interpreter', () => {
  const path = join(fixture.directory, 'script'); writeFileSync(path, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  expect(() => assertProcessSignerTool({ ...fixture.tool, path, ownerUid: statSync(path).uid, digest: fileDigest(path), mode: 0o700 }))
    .toThrow('PROCESS_SIGNER_TOOL_SHEBANG_REGISTER_INTERPRETER');
});
it.each([['no interpreter line', 'exec /bin/true\n'], ['byte-order mark before #!', '\ufeff#!/bin/sh\nexit 0\n']])(
  'refuses a non-native executable (%s) that the system would run under /bin/sh', (_name, body) => {
    const path = join(fixture.directory, 'wrapper'); writeFileSync(path, body, { mode: 0o700 });
    expect(() => assertProcessSignerTool({ ...fixture.tool, path, ownerUid: statSync(path).uid, digest: fileDigest(path), mode: 0o700 }))
      .toThrow('PROCESS_SIGNER_TOOL_NOT_NATIVE');
  });
