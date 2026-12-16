// Sandbox assertions use only synthetic canaries and public filesystem identity metadata.
import { assertSandboxCleanliness } from './host-isolation-cleanliness.mjs';
export const hostIsolationProbe = `
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const expected = JSON.parse(process.argv[1]);
const cleanliness = (${assertSandboxCleanliness.toString()})(assert, fs, process.env);
const stat = fs.statSync('/workspace', { bigint: true });
assert.equal(stat.ino.toString(), expected.inode);
assert.equal(stat.birthtimeNs.toString(), expected.birthtimeNs);
const device = (((stat.dev >> 8n) & 0xfffn) | ((stat.dev >> 32n) & 0xfffff000n)) + ':' +
  ((stat.dev & 0xffn) | ((stat.dev >> 12n) & 0xffffff00n));
const metadata = fs.readFileSync('/run/udev/data/b' + device, 'utf8');
assert.equal([...metadata.matchAll(/^E:ID_FS_UUID=([^\\n]+)$/gm)][0]?.[1].toLowerCase(), expected.filesystemUuid);
assert(fs.lstatSync('/dev/disk/by-uuid/' + expected.filesystemUuid).isSymbolicLink());
const mounts = fs.readFileSync('/proc/self/mountinfo', 'utf8').trim().split('\\n');
for (const path of ['/run/udev/data', '/dev/disk/by-uuid']) {
  const mount = mounts.find(line => line.split(' ')[4] === path);
  assert(mount?.split(' ')[5].split(',').includes('ro'), 'identity metadata is not read-only');
}
function walk(path) {
  for (const name of fs.readdirSync(path)) {
    const child = path + '/' + name, st = fs.lstatSync(child);
    assert(!st.isBlockDevice(), 'exposed block device');
    if (st.isDirectory()) walk(child);
  }
}
walk('/dev');
// No host home mounts or credential directories: only the enumerated fixture root is visible.
assert(!fs.existsSync('/home')); assert(!fs.existsSync('/root')); assert(!fs.existsSync('/Users'));
const passwd = fs.readFileSync('/etc/passwd', 'utf8');
assert.equal(passwd.trim().split('\\n').length, 2);
assert(passwd.includes(':/fixture-home:'));
const nested = spawnSync('/usr/bin/unshare', ['-Ur', '/usr/bin/true'], { env: {}, timeout: 5000, encoding: 'utf8' });
assert.equal(nested.error, undefined); assert.notEqual(nested.status, 0);
assert(/Operation not permitted|Permission denied|No space left on device/.test(nested.stderr));
console.log(JSON.stringify({ identityMetadataReadOnly: true, noExposedBlockNodes: true,
  noRealHome: true, ...cleanliness, nestedNamespaceRefused: true,
  inode: stat.ino.toString(), birthtimeNs: stat.birthtimeNs.toString(), filesystemUuid: expected.filesystemUuid }));
`;
