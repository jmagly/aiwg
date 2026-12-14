import type path from 'node:path';
export function sourcePathApi(file: string): typeof path;
export function sourceIdentity(file: string): string;
export function sourceWithin(root: string, file: string): boolean;
export function isStagingSource(file?: string): boolean;
export function isBackupSource(file?: string): boolean;
export function withoutBackupSources<T>(config: T, target: string): T;
export function assertLogicalReceiptSources(value: unknown): void;
