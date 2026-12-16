// Locator-free refusal codes shared by signing and nonsigning Jev consumers.
export class HostRegistryError extends Error {
  constructor(code, detail = '') {
    const platformRefusal = ['WINDOWS_SIGNING_UNSUPPORTED', 'MACOS_SIGNING_NOT_QUALIFIED'].includes(code);
    super(platformRefusal ? detail : `${code}${detail ? `: ${detail}` : ''}. Run aiwg effect keys inspect --format json in the affected workspace; review the account registry with its administrator.`);
    this.name = 'HostRegistryError';
    this.code = code;
    this.exitCode = platformRefusal || code.startsWith('UNSUPPORTED_') ? 2 : 6;
  }
}
export function refuse(code, detail) { throw new HostRegistryError(code, detail); }
