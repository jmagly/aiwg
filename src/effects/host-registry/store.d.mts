import type { AccountContext } from './account-context.mjs';
import type { HostRegistry } from './schema-types.js';
export interface RegistryView { registry: HostRegistry; digest: string; bytes: Buffer }
export function readRegistry(context?: AccountContext): Promise<RegistryView>;
export function readJevRegistry(context?: AccountContext): Promise<RegistryView | null>;
export function assertRuntimeDowngradeAllowed(context?: AccountContext): Promise<void>;
export { withRegistryLock } from './lock.mjs';
