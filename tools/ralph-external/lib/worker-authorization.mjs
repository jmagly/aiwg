// One-shot launcher flags share the resolved invocation's offline proof gate.
import { importImpl } from '../../_resolve-impl.mjs';

export async function validateWorkerLaunchAuthorization(options, invocation, at) {
  const { checkWorkerAuthorization } = await importImpl(import.meta.url, 'serve/worker-authorization.js');
  const authorization = await checkWorkerAuthorization({ ...options, accessRole: invocation.accessRole, cwd: invocation.cwd, briefPath: invocation.briefPath },
    invocation.authorization ?? options.verifiedAuthorization, at);
  if (authorization) options.verifiedAuthorization = authorization;
}

export function workerAuthorizationEvidence(options, invocation) {
  const authorization = invocation.authorization ?? options.verifiedAuthorization;
  return authorization ? { authorizationBundleDigest: authorization.bundleDigest } : {};
}
