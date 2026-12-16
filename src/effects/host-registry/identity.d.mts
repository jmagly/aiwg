import type { AccountContext } from './account-context.mjs';
import type { HostDirectory } from './schema-types.js';
export function directoryIdentity(path: string, context?: AccountContext): HostDirectory;
export function projectIdentity(paths: { workspace: string; gitDir?: string | null; artifactRoot: string }, context?: AccountContext): { workspace: HostDirectory; gitDir: HostDirectory | null; artifactRoot: HostDirectory };
export function sameDirectoryIdentity(a: HostDirectory, b: HostDirectory): boolean;

export function sameFilesystemIdentity(a: HostDirectory, b: HostDirectory): boolean;
