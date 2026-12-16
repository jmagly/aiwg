// Strict public config preimages for date-only proposals; no credential or config writes.
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, parse, resolve, join } from 'node:path';
import { accountContext } from '../effects/host-registry/account-context.mjs';
import { readPublicFile, parsePublicJson } from '../security/trust-public-io.js';
import { sha256 } from '../security/artifact-trust.js';

export function renewalDirectory(path: string): string {
  if (!isAbsolute(path) || resolve(path) !== path || realpathSync(path) !== path
    || !lstatSync(path).isDirectory()) throw new Error('Renewal target must be an exact canonical absolute directory');
  return path;
}
export function renewalFile(path: string): Buffer {
  let current = parse(path).root;
  for (const part of dirname(path).slice(current.length).split('/').filter(Boolean)) {
    current = join(current, part);
    const stat = lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Unsafe renewal parent: ${current}`);
  }
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== accountContext().uid
    || stat.mode & 0o022) throw new Error(`Unsafe renewal config: ${path}`);
  return readPublicFile(path, 1024 * 1024);
}
export function optionalRenewalFile(path: string): Buffer | null {
  let current = parse(path).root;
  for (const part of path.slice(current.length).split('/').filter(Boolean)) {
    current = join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) throw new Error('Unsafe renewal copy path');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return null;
    }
  }
  return renewalFile(path);
}
export const renewalDigest = (bytes: Uint8Array): string => `sha256:${sha256(bytes)}`;
export function renewalConfig(path: string) {
  const config = parsePublicJson(renewalFile(path), 1024 * 1024);
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Renewal config must be an object');
  return config;
}
