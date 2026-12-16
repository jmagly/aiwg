// Single release qualification switch; no environment or project configuration can enable signing.
import { runtime } from './runtime.mjs';
export const MACOS_SIGNING_QUALIFIED = false;
export function signingPlatformRefusal(platform = runtime.platform()) {
  if (platform === 'win32') return { code: 'WINDOWS_SIGNING_UNSUPPORTED',
    message: 'Signing on Windows is not supported yet. See https://git.integrolabs.net/roctinam/aiwg/issues/5041.' };
  if (platform === 'darwin' && !MACOS_SIGNING_QUALIFIED) return { code: 'MACOS_SIGNING_NOT_QUALIFIED',
    message: 'Signing on macOS is not qualified yet. See https://git.integrolabs.net/roctinam/aiwg/issues/5047.' };
  return null;
}
