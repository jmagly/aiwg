// Keep credential locators separate from registered signing files and native-store entries.
import { basename, dirname, join, parse, resolve, sep } from 'node:path';
import { accountPaths } from './files.mjs';
import { isCanonicalPath } from './schema.mjs';
import { runtime } from './runtime.mjs';
import { HostRegistryError } from './errors.mjs';
import type { HostCredentialInput, HostProvider, HostRegistry } from './schema-types.js';

function realLocation(path: string): string {
  const suffix: string[] = [];
  // Native realpath preserves symlink/.. semantics; Node's JS realpath normalizes first.
  let current = path;
  for (;;) {
    try { return join(runtime.fs.realpathSync.native(current), ...suffix); }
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
  return directory === resolve(accountPaths().account.homedir) || directory === parse(directory).root ? [] : [directory];
}
function signingFile(path: string): string[] {
  return [path, ...keyDirectory(dirname(path)), ...keyDirectory(dirname(realLocation(path)))];
}
function keyLocations(provider: HostProvider): string[] {
  if (provider.kind === 'file') return [...signingFile(provider.path), provider.path + '.next'];
  if (provider.kind === 'tpm-credential') return signingFile(provider.blobPath);
  if (provider.kind === 'keychain' && provider.keychainPath) return signingFile(provider.keychainPath);
  if (provider.kind === 'onepassword') return [...keyDirectory(provider.configDir), ...keyDirectory(realLocation(provider.configDir))];
  if (provider.kind === 'bitwarden') return [...keyDirectory(provider.stateDir), ...keyDirectory(realLocation(provider.stateDir))];
  return [];
}
export function assertCredentialKeySeparation(registry: HostRegistry, added: HostProvider | HostCredentialInput): void {
  const credential = added.kind === 'private-file' || added.kind === 'native';
  const inputs = credential ? [added as HostCredentialInput] : registry.credentialInputs;
  const keys = credential ? registry.providers : [added as HostProvider];
  const collision = () => { throw new HostRegistryError(credential
    ? 'CREDENTIAL_INPUT_SIGNING_KEY_COLLISION' : 'SIGNING_KEY_CREDENTIAL_INPUT_COLLISION'); };
  for (const input of inputs) {
    if (input.kind === 'native') {
      // Helpers use literal service/account argv values; Linux lookup spans collections.
      // Tool IDs do not scope an entry. macOS inputs always use the account's fixed keychain.
      for (const key of keys) if (key.kind === 'keychain' && key.service === input.service && key.account === input.account
        && (runtime.platform() !== 'darwin' || key.keychainPath === accountPaths().context.platformPaths.keychain)) collision();
      continue;
    }
    if (!isCanonicalPath(input.path)) throw new Error('REGISTRY_SEMANTIC_INVALID');
    const path = realLocation(input.path);
    for (const key of keys) for (const location of keyLocations(key)) {
      const signing = realLocation(location);
      if (inside(path, signing) || inside(signing, path)) {
        collision();
      }
    }
  }
}
