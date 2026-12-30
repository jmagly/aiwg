// Read bounded host-only receipt names; never turn their parent roots into exclusions.
import { openSync, closeSync, fstatSync, readSync, constants } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';

export function readScopeRecordFiles(scope, cwd) {
  if (!scope.hostRecordFile) return [];
  const fd = openSync(scope.hostRecordFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || (stat.mode & 0o077)
      || stat.size > 1048576) throw new Error('Unsafe worker scope host record file');
    const buffer = Buffer.alloc(1048577);
    let length = 0, size;
    while (length < buffer.length && (size = readSync(fd, buffer, length, buffer.length - length, null))) length += size;
    const bytes = buffer.subarray(0, length);
    if (bytes.length > 1048576 || bytes.length && bytes.at(-1) !== 10) throw new Error('Invalid worker scope host record file');
    const lines = bytes.toString('utf8').split('\n').filter(Boolean);
    if (lines.length > 8192) throw new Error('Worker scope host record file count limit exceeded');
    return [...new Set(lines.map(line => {
      const filename = JSON.parse(line);
      if (typeof filename !== 'string' || !isAbsolute(filename) || resolve(filename) !== filename
        || !scope.hostReceiptRoots?.some(root => filename.startsWith(`${root}/`))) throw new Error('Invalid worker scope host receipt path');
      return relative(cwd, filename);
    }))].filter(filename => filename && !filename.startsWith('../') && !isAbsolute(filename));
  } finally { closeSync(fd); }
}
