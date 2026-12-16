import type { AccountContext } from './account-context.mjs';
export interface JevCoordinates { origin: string; role: string; mount: string; path: string }
export function guardJevCredential(coordinates: JevCoordinates, context?: AccountContext): Promise<string>;
