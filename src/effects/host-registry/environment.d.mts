import type { AccountContext } from './account-context.mjs';
import type { HostProvider } from './schema-types.js';
export function assertSigningBoundary(env?: NodeJS.ProcessEnv): void;
export function assertSigningPlatform(): void;
export function assertSigningEnvironment(env?: NodeJS.ProcessEnv, network?: boolean, execArgv?: string[], context?: AccountContext): void;
export function signingPreflight(env?: NodeJS.ProcessEnv, network?: boolean, execArgv?: string[], context?: AccountContext): void;
export function linuxNativeEnvironment(env?: NodeJS.ProcessEnv, context?: AccountContext): Record<string, string>;
export function macOsKeychainRead(provider: Pick<Extract<HostProvider, { kind: 'keychain' }>, 'service' | 'account' | 'keychainPath'>, operation?: string, context?: AccountContext): { executable: string; args: string[]; cwd: string; env: Record<string, string> };

export function qualifyAccountStorage(context?: import('./account-context.mjs').AccountContext): void;

export function adoptionPlanningPreflight(env?: NodeJS.ProcessEnv, execArgv?: string[]): void;
