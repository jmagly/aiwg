// Digest-addressed public history is reused byte-for-byte and never healed by another project operation.
import { optionalPublic } from './inventory.js';
import type { MutationFile } from './operation.js';
export function immutableSnapshot(path: string, bytes: Buffer): MutationFile {
  const before = optionalPublic(path);
  if (before && !before.equals(bytes)) throw new Error(`IMMUTABLE_HOST_SNAPSHOT_CHANGED: ${path}`);
  return { path, before, after: bytes };
}
