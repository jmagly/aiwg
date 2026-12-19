// Shared bounded public-file reader supports native ESM registry validation and TypeScript authoring.
import { constants, openSync, closeSync, fstatSync, lstatSync, readSync } from 'node:fs';

export const PUBLIC_LIMIT = 32 * 1024 * 1024;
export function readPublicFile(file, limit = PUBLIC_LIMIT) {
  const before = lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > limit) throw new Error('Invalid bounded public input');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const initial = fstatSync(fd);
    if (!initial.isFile() || initial.nlink !== 1 || initial.dev !== before.dev || initial.ino !== before.ino || initial.size > limit) throw new Error('Public input changed');
    const bytes = Buffer.alloc(initial.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    const after = fstatSync(fd), named = lstatSync(file);
    if (length !== initial.size || after.size !== initial.size || after.mtimeMs !== initial.mtimeMs
      || after.ctimeMs !== initial.ctimeMs || after.nlink !== 1 || named.ino !== initial.ino || named.dev !== initial.dev) throw new Error('Public input changed');
    return bytes.subarray(0, length);
  } finally { closeSync(fd); }
}
