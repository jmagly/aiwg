import type { HostProject, HostDirectory } from './schema-types.js';
export function workspaceGitDir(workspace: string): string | null;
export function workspaceIdentity(workspace: string): Pick<HostProject, 'workspace' | 'gitDir' | 'artifactRoot'>;
export function assertWorkspaceIdentity(project: HostProject): void;
export function observedDirectory(path: string): HostDirectory | null;
