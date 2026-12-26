// Keep credential locators outside registered signing files and their private directories.
import { homedir } from 'node:os';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';
import { runtime } from './runtime.mjs';
import type { HostCredentialInput, HostProvider, HostRegistry } from './schema-types.js';

function realLocation(path: string): string {
  const suffix: string[] = [];
  let current = resolve(path);
  for (;;) {
    try { return join(runtime.fs.realpathSync(current), ...suffix); }
    catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '') || dirname(current) === current) {
        throw new Error('CREDENTIAL_SIGNING_PATH_UNAVAILABLE');
      }
      suffix.unshift(basename(current));
      current = dirname(current);
    }
  }
}
const inside = (path: string, parent: string) => path === parent || path.startsWith(parent + sep);
// A key kept directly in the home directory or filesystem root must not reserve that whole tree.
function keyDirectory(path: string): string[] {
  const directory = resolve(path);
  return directory === resolve(homedir()) || directory === parse(directory).root ? [] : [directory];
}
function keyLocations(provider: HostProvider): string[] {
  if (provider.kind === 'file') return [provider.path, provider.path + '.next', ...keyDirectory(dirname(provider.path)), ...keyDirectory(dirname(realLocation(provider.path)))];
  if (provider.kind === 'tpm-credential') return [provider.blobPath, ...keyDirectory(dirname(provider.blobPath))];
  if (provider.kind === 'keychain' && provider.keychainPath) return [provider.keychainPath, ...keyDirectory(dirname(provider.keychainPath))];
  if (provider.kind === 'onepassword') return [provider.configDir];
  if (provider.kind === 'bitwarden') return [provider.stateDir];
  return [];
}
export function assertCredentialKeySeparation(registry: HostRegistry, added: HostProvider | HostCredentialInput): void {
  const credential = added.kind === 'private-file';
  const inputs = credential ? [added] : registry.credentialInputs.filter(input => input.kind === 'private-file');
  const keys = credential ? registry.providers : [added as HostProvider];
  for (const input of inputs) {
    if (input.kind !== 'private-file') continue;
    const path = realLocation(input.path);
    for (const key of keys) for (const location of keyLocations(key)) {
      const signing = realLocation(location);
      if (inside(path, signing) || inside(signing, path)) {
        throw new Error(credential ? 'CREDENTIAL_INPUT_SIGNING_KEY_COLLISION' : 'SIGNING_KEY_CREDENTIAL_INPUT_COLLISION');
      }
    }
  }
}
