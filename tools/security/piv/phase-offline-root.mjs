// #5013 authors, exports, attaches, inspects and installs a P-256 root; private signing remains external.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPublicKey } from 'node:crypto';
import { guardQualificationWrite } from './qualification-plan.mjs';
import { impl, passed, requireCase } from './qualification-api.mjs';
import { hash } from './qualification-evidence.mjs';
import { resumeRoot, recordRootEvidence } from './qualification-resume-root.mjs';
export const ROLE_YAML = `apiVersion: ops.aiwg.io/v1
kind: OpsRole
metadata:
  name: piv-qualification-reader
spec:
  description: Disposable qualification documentation reader
  tools:
    allow: [Read, Grep, Glob]
    deny: [Write, Edit, Bash]
  blast_radius_ceiling: low
  gates:
    required_for: [low, medium, high, critical]
  audit:
    level: minimal
  restrictions:
    read_only: true
    no_mutations: true
    allowed_paths: [docs]
`;
export async function offlineRoot(ctx) {
  const { trustAuthoringCommand } = await impl('cli/handlers/trust-authoring.js');
  const { initTrustDraft } = await impl('security/trust-authoring-edits.js');
  const { parseDraft, publicIdentity } = await impl('security/trust-authoring.js');
  const { readJevRegistry } = await impl('effects/host-registry/store.mjs');
  const { prepareTrustInstall } = await impl('security/trust-paired-installer.js');
  const file = name => join(ctx.staging, name);
  const call = async args => {
    const response = await trustAuthoringCommand({ cwd: ctx.options.workspace, args: ['trust', ...args, '--json'] });
    requireCase(response?.exitCode === 0, 'PIV_ROOT_AUTHORING_REFUSED'); return JSON.parse(response.message);
  };
  const exported = (ctx.vendor ?? (argv => ctx.execute(ctx.ykman, argv)))(['--device', ctx.options['device-serial'], 'piv', 'keys', 'export', ctx.options['root-slot'], file('root.pub')]);
  requireCase(exported.status === 0, 'PIV_ROOT_PUBLIC_EXPORT_REFUSED');
  const key = createPublicKey(readFileSync(file('root.pub')));
  requireCase(key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1', 'PIV_ROOT_P256_REQUIRED');
  ctx.roleYaml = ROLE_YAML; ctx.assignment = { agent: 'piv-fixture-reader', repo: ctx.project.project, environment: 'local' };
  ctx.principal = 'piv-fixture-operator'; ctx.delegation = 'piv-fixture-reader';
  writeFileSync(file('role.yaml'), ctx.roleYaml, { mode: 0o600, flag: 'wx' });
  if (ctx.project.acceptedRoot) {
    await resumeRoot(ctx, key);
    return passed('P256_RUN_OWNED_ROOT_RECHECKED');
  }
  const flags = new Map(Object.entries({ '--root-key': ['piv-offline=' + file('root.pub')], '--custodian': ['piv-offline=fixture operator'],
    '--principal': [ctx.principal], '--approval-ref': [ctx.provider.id], '--role-file': [file('role.yaml')], '--agent': [ctx.assignment.agent],
    '--repo': [ctx.assignment.repo], '--environment': ['local'], '--delegation-ref': [ctx.delegation],
    '--expires-at': [new Date(Date.now() + 86400_000).toISOString()] }));
  const draft = initTrustDraft(flags, ctx.options.workspace, ctx.options.workspace, new Date().toISOString());
  // Public routine anchor is required to verify the independently signed outer ledger offline.
  const view = await readJevRegistry(), routine = view.registry.providers.find(p => p.id === ctx.project.routine.custom?.providerRef);
  requireCase(routine && routine.kind !== 'hardware' && routine.publicSpkiDer !== ctx.provider.publicSpkiDer, 'PIV_DISTINCT_ROUTINE_REQUIRED');
  draft.signed.identities.push(publicIdentity('piv-routine-anchor', 'fixture routine', Buffer.from(routine.publicSpkiDer, 'base64')));
  parseDraft(Buffer.from(JSON.stringify(draft)));
  writeFileSync(file('draft.json'), JSON.stringify(draft), { mode: 0o600, flag: 'wx' });
  await call(['export-signing-bytes', '--draft', file('draft.json'), '--out', file('root-body.bin')]);
  await call(['inspect', '--signing-bytes', file('root-body.bin'), '--show-scopes']);
  ctx.report.digests.body = hash(readFileSync(file('root-body.bin')));
  await ctx.confirm(`Independently inspect ${file('root-body.bin')}. SHA-256 ${ctx.report.digests.body}.
Externally sign these exact bytes with slot ${ctx.options['root-slot']}: P-256, SHA-256 exactly once, DER (no FIDO/SSHSIG).
Use the reviewed vendor tool outside this process; enter PIN only at its trusted terminal. Save ONLY the public DER signature as ${file('root-signature.der')} (0600).
Return after signing; no PIN, private key or backend transcript is accepted here.`, 'signature-ready');
  await call(['attach-signature', '--draft', file('draft.json'), '--identity-id', 'piv-offline', '--signature-file', file('root-signature.der'),
    '--signature-encoding', 'p256-der', '--payload-sha256', ctx.report.digests.body.slice(7), '--out', file('root.json')]);
  await call(['inspect', '--file', file('root.json'), '--show-scopes']);
  ctx.rootBytes = readFileSync(file('root.json')); ctx.root = JSON.parse(ctx.rootBytes); ctx.report.digests.root = hash(ctx.rootBytes);
  recordRootEvidence(ctx);
  await ctx.confirm(`Independently check root fingerprint ${ctx.report.digests.root} against ${file('root.json')}. Accept only this disposable root.`, ctx.report.digests.root);
  const { parseRegistryArgs } = await impl('effects/host-registry/arguments.js');
  const { authorizeOperation } = await impl('effects/host-registry/authorize.js');
  const request = { operation: 'bootstrap', workspace: ctx.options.workspace,
    args: ['--workspace', ctx.options.workspace, '--root', file('root.json'), '--fingerprint', ctx.report.digests.root.slice(7),
      '--expected-registry-digest', (await readJevRegistry()).digest, '--first-enrollment', '--ack-first-enrollment-no-admin', '--interactive'] };
  const prepared = await guardQualificationWrite(ctx, await prepareTrustInstall(request));
  const installed = await authorizeOperation(prepared, parseRegistryArgs(request.args), ctx.interaction);
  requireCase(installed.exitCode === 0, 'PIV_ROOT_INSTALL_REFUSED');
  return passed('P256_EXTERNAL_DER_ATTACHED_INSPECTED_INSTALLED');
}
