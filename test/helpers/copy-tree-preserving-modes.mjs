// Copies a directory tree like `cp -a`, keeping every mode bit on every Node 24 release.
import { chmodSync, cpSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

function restoreModes(source, destination) {
  const stat = lstatSync(source);
  if (stat.isSymbolicLink()) return;
  chmodSync(destination, stat.mode & 0o7777);
  if (stat.isDirectory()) for (const name of readdirSync(source)) restoreModes(join(source, name), join(destination, name));
}

/** Node 24.15 cpSync creates copied directories from the umask (#5051 CI); later releases keep source modes. */
export function copyTreePreservingModes(source, destination) {
  cpSync(source, destination, { recursive: true });
  restoreModes(source, destination);
}
