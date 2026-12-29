import type { HostRegistry } from './schema-types.js';
export function validateRegistry(value: unknown): HostRegistry;
export function isCanonicalPath(path: string): boolean;
export function validateShape<T = unknown>(definition: string, value: unknown): T;
