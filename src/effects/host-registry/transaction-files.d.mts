import type { HostJournal } from './schema-types.js';
import type { AccountRegistryPaths } from './files.mjs';
export function preimage(path: string, uid: number): Buffer | null;
export function publishControlFile(path: string, bytes: Uint8Array, uid: number): void;
export function validateFileTargets(paths: AccountRegistryPaths, journal: HostJournal): void;
