/** Runtime surface vocabulary, separate from provider identity and capability ids. */
export type ProviderRuntimeSurface = 'cli' | 'desktop' | 'web' | 'ssh' | 'wsl' | 'cloud' | null;

/**
 * Classify only recorded Claude signals from the supplied environment.
 * HOST_SESSION_ID is opaque: the recorded local_<uuid> identifies a host
 * session, not a surface. Neither it nor CLAUDECODE alone identifies a UI.
 * Remote/web entrypoint spellings are unverified and deliberately unmapped.
 */
export function detectClaudeSurface(env: NodeJS.ProcessEnv): ProviderRuntimeSurface {
  const entrypoint = env.CLAUDE_CODE_ENTRYPOINT?.trim();
  const desktopVersion = env.CLAUDE_CODE_DESKTOP_APP_VERSION?.trim();
  if (entrypoint && entrypoint !== 'cli' && entrypoint !== 'claude-desktop') return null;
  if (entrypoint === 'cli') return desktopVersion ? null : 'cli';
  if (entrypoint === 'claude-desktop' || desktopVersion) return 'desktop';
  return null;
}
