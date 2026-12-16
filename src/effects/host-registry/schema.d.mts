import type { HostRegistry } from './schema-types.js';
export function validateRegistry(value: unknown): HostRegistry;
export function validateShape<T = unknown>(definition: string, value: unknown): T;
