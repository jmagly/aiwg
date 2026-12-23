// Read the approval template's vault pin from the resolver's existing host environment.
import { createHash } from 'node:crypto';

export function dagLiveSecretService(env: NodeJS.ProcessEnv): { origin: string; secretPathDigest: `sha256:${string}` } {
  let url: URL;
  try { url = new URL(env.BAO_ADDR ?? ''); } catch { throw new Error('D12 configuration requires BAO_ADDR (HTTPS origin)'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) {
    throw new Error('D12 configuration requires BAO_ADDR (HTTPS origin)');
  }
  const path = env.AIWG_JEV_OPENBAO_SECRET_PATH;
  if (typeof path !== 'string' || !/^[a-z0-9_-]+\/data\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(path)) {
    throw new Error('D12 configuration requires AIWG_JEV_OPENBAO_SECRET_PATH (KV v2 locator)');
  }
  return { origin: url.origin, secretPathDigest: `sha256:${createHash('sha256').update(path).digest('hex')}` };
}
