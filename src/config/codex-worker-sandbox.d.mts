export interface CodexSandboxSettings { extraWritableRoots?: string[]; nixDaemonSocket?: boolean }
export interface NormalizedCodexSandboxSettings { extraWritableRoots: string[]; nixDaemonSocket: boolean }
export const NIX_DAEMON_SOCKET: string;
export function normalizeCodexSandboxSettings(settings?: CodexSandboxSettings, home?: string): NormalizedCodexSandboxSettings;
export function codexSandboxSettingsMatch(recorded: NormalizedCodexSandboxSettings | undefined, configured?: CodexSandboxSettings): boolean;
export function codexSandboxArgs(settings?: CodexSandboxSettings, sandbox?: string, probe?: boolean, cliVersion?: string): string[];
export function stripCodexSandboxArgs(args: string[], sandbox: string): string[];
