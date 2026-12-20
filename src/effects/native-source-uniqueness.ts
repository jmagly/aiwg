// The pinned secret-tool lookup cannot enumerate Secret Service SearchItems identities.
import { sourceFailure } from './key-source-errors.js';
export function assertNativeSourceUniqueness(platform: string): void {
  if (platform === 'linux') throw sourceFailure('manager-refused');
}
