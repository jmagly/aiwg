// Build the host-owned authority denial manifest from every registered source.
import { dirname, join } from 'node:path';
import { accountPaths } from './files.mjs';
import { objectDigest } from './operation.js';
import type { HostRegistry } from './schema-types.js';
export function sourceResourceManifest(registry: HostRegistry) {
  const { account, security, context } = accountPaths();
  const paths = new Set([security, join(account.homedir, '.ssh'), join(account.homedir, '.gnupg'),
    join(account.homedir, '.local/share/keyrings'), dirname(context.platformPaths.keychain),
    context.platformPaths.runtimeDirectory, '/run/systemd', '/run/dbus', '/run/pcscd', '/dev/tpm0', '/dev/tpmrm0']);
  for (const tool of registry.tools) for (const entry of [tool, ...tool.dependencies]) paths.add(entry.path);
  for (const input of registry.credentialInputs) if (input.kind === 'private-file') paths.add(input.path);
  for (const provider of registry.providers) {
    if (provider.kind === 'file') { paths.add(provider.path); paths.add(provider.path + '.next'); }
    if (provider.kind === 'tpm-credential') paths.add(provider.blobPath);
    if (provider.kind === 'onepassword') paths.add(provider.configDir);
    if (provider.kind === 'bitwarden') paths.add(provider.stateDir);
    if (provider.kind === 'vault-kv-v2' || provider.kind === 'transit') paths.add(provider.caFile);
    if (provider.kind === 'keychain' && provider.keychainPath) paths.add(provider.keychainPath);
  }
  for (const project of registry.projects) {
    paths.add(join(project.artifactRoot.path, 'security'));
    paths.add(join(project.workspace.path, '.aiwg/aiwg.config'));
    paths.add(join(project.workspace.path, '.aiwg-location'));
    for (const source of project.ceilingPreimages) paths.add(source.sourcePath);
  }
  const resources = [...paths].sort();
  return { resources, digest: objectDigest(resources) };
}

export function sourceResourcesDigest(registry: HostRegistry): string {
  return objectDigest({ tools: registry.tools, credentialInputs: registry.credentialInputs,
    providers: registry.providers.map(({ qualification: _qualification, ...provider }) => provider),
    projects: registry.projects, jevRefusals: registry.jevRefusals, tombstones: registry.tombstones });
}
