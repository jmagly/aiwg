// Flag-only portable authorization export and offline verification.
import { readFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { AiwgError } from '../cli/errors.js';
import { authorizationBundleTrust, exportAuthorizationBundle, verifyAuthorizationBundle } from '../effects/authorization-bundle.js';
import { authorizationReadLedger } from '../policy/authorization-operations.js';

export async function authorizationBundleCli(operation: string, flags: Record<string, string>, target: string, cwd: string) {
  const usage = (message: string) => new AiwgError({ code: 'ERR_AUTHORIZATION_USAGE', message, exitCode: 2 });
  if (operation === 'export') {
    if (Boolean(flags['--grant']) === Boolean(flags['--receipt'])) throw usage('Choose exactly one of --grant or --receipt');
    const bundle = await exportAuthorizationBundle(await authorizationReadLedger(target), { grant: flags['--grant'], receipt: flags['--receipt'] });
    console.log(JSON.stringify(bundle, null, 2));
    return;
  }
  if (!flags['--bundle']) throw usage('--bundle is required for offline verification');
  const strictWorkspace = flags['--strict-workspace'];
  const roleResource = flags['--role-resource'];
  const assignments = ['--assignment-agent', '--assignment-repo', '--assignment-environment'];
  const hasAssignment = assignments.some(flag => flags[flag]);
  if (strictWorkspace && !isAbsolute(strictWorkspace) || (roleResource || hasAssignment) && !strictWorkspace
    || (roleResource || hasAssignment) && (!roleResource || !/^role:sha256:[a-f0-9]{64}$/.test(roleResource) || assignments.some(flag => !flags[flag]))) {
    throw usage('Strict verification needs an absolute source workspace and complete literal role assignment when supplied');
  }
  const policy = strictWorkspace ? { approvalPolicy: 'strict-independent' as const, workspace: strictWorkspace,
    ...(roleResource ? { roleResource, assignment: { agent: flags['--assignment-agent'], repo: flags['--assignment-repo'], environment: flags['--assignment-environment'] } } : {}) } : undefined;
  const at = flags['--at'] ?? new Date().toISOString();
  const { ARTIFACT_VERIFICATION_EXIT_CODES: codes } = await import('../security/artifact-verifier.js');
  let bytes: string;
  let root: Awaited<ReturnType<typeof authorizationBundleTrust>>;
  try {
    bytes = await readFile(resolve(cwd, flags['--bundle']), 'utf8');
    root = await authorizationBundleTrust(target, flags['--trust-root'] ? resolve(cwd, flags['--trust-root']) : undefined);
  } catch {
    const result = { status: 'offline-evidence-missing', reason: 'OFFLINE_VERIFICATION_MATERIAL_MISSING', exitCode: codes['offline-evidence-missing'] };
    console.log(JSON.stringify(result));
    throw new AiwgError({ code: 'ERR_AUTHORIZATION_BUNDLE', message: result.reason, exitCode: result.exitCode });
  }
  let value: unknown;
  try { value = JSON.parse(bytes); }
  catch {
    console.log(JSON.stringify({ status: 'malformed', reason: 'MALFORMED_INPUT', exitCode: codes.malformed }));
    throw new AiwgError({ code: 'ERR_AUTHORIZATION_BUNDLE', message: 'MALFORMED_INPUT', exitCode: codes.malformed });
  }
  const result = verifyAuthorizationBundle(value, root, at, policy);
  console.log(JSON.stringify(result, null, 2));
  if (result.exitCode) throw new AiwgError({ code: 'ERR_AUTHORIZATION_BUNDLE', message: result.reason, exitCode: result.exitCode });
}
