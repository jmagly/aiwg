// Refusal codes and public explanations shared by signing and nonsigning Jev consumers.
export const sandboxMappingMessage = "This folder looks like it's owned by a sandbox or container mapping, not a real user. Run this command from your own terminal outside the sandbox.";
const container = "Signing needs the project on a regular local disk; containers aren't supported yet. Status and --dry-run still work here.";
const filesystemMessages = {
  FS_OVERLAY_UNSUPPORTED: container,
  REGISTRY_USER_NAMESPACE: container,
  FS_IDENTITY_UNAVAILABLE: "Signing needs a regular local disk with readable filesystem identity metadata; AIWG can't identify this disk (containers may lack udev data). Move the project to supported local storage or restore its OS identity metadata. Status and --dry-run still work here.",
  FS_TMPFS_UNSUPPORTED: 'Signing needs a regular local disk; the project is on a temporary memory filesystem. Move it to supported local storage. Status and --dry-run still work here.',
  FS_NETWORK_UNSUPPORTED: 'Signing needs a regular local disk; the project is on a network filesystem. Move it to supported local storage. Status and --dry-run still work here.',
  FS_BTRFS_SUBVOLUME_UNSUPPORTED: 'Signing on btrfs subvolumes is not supported yet. Move the project to supported local ext4/XFS/APFS storage. Status and --dry-run still work here.',
  FS_PROFILE_UNSUPPORTED: 'Signing needs writable local ext4/XFS/APFS storage; this filesystem type or read-only mount is not supported. Move the project to supported local storage. Status and --dry-run still work here.',
  FS_APFS_IDENTITY_UNAVAILABLE: "Signing needs writable local APFS storage with a unique volume identity; AIWG can't identify this APFS volume. Restore its OS volume metadata or move the project to supported local storage. Status and --dry-run still work here.",
  FS_IDENTITY_CHANGED: 'Signing stopped because the disk or directory changed while AIWG checked it. Stop moving or replacing it, then retry status before signing.',
};
export function filesystemMessage(code) { return filesystemMessages[code] ?? ''; }
export function explainRegistryError(code, detail) {
  if (code === 'REGISTRY_ANCESTOR_UNSAFE' && detail.includes(`${sandboxMappingMessage}\n`)) {
    detail = `${sandboxMappingMessage}\n${detail.replace(`${sandboxMappingMessage}\n`, '')}`;
  }
  const sentence = filesystemMessage(code);
  return detail + (sentence && !detail.includes(sentence) ? '\n' + sentence : '');
}
export class HostRegistryError extends Error {
  constructor(code, detail = '') {
    const platformRefusal = ['WINDOWS_SIGNING_UNSUPPORTED', 'MACOS_SIGNING_NOT_QUALIFIED'].includes(code);
    super(platformRefusal ? detail : `${code}${detail ? `: ${detail}` : ''}. ${filesystemMessage(code) ? filesystemMessage(code) + ' ' : ''}Run aiwg effect keys inspect --format json in the affected workspace; review the account registry with its administrator.`);
    this.name = 'HostRegistryError';
    this.code = code;
    this.exitCode = platformRefusal || code.startsWith('UNSUPPORTED_') ? 2 : 6;
  }
}
export function refuse(code, detail) { throw new HostRegistryError(code, detail); }
