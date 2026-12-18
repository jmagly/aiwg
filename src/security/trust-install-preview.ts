// Explain the exact public root in a frozen install preview before terminal consent.
import type { HostOutput } from '../effects/host-registry/schema-types.js';
import type { PreparedOperation } from '../effects/host-registry/operation.js';
import { parsePublicTrustRoot } from './trust-authoring.js';
import { authoringReport } from './trust-authoring-report.js';
import { sha256 } from './artifact-trust.js';
export function trustInstallPreview(result: HostOutput, prepared: PreparedOperation, args: readonly string[]): void {
  const file = prepared.files.find(file => file.path.endsWith('/artifact-trust-root.json') && file.after);
  if (!file?.after) return;
  const root = parsePublicTrustRoot(file.after);
  const report = authoringReport(root, 'inspect-file', 'root', false).report;
  result.reasonDetail = [...(result.reasonDetail ? [result.reasonDetail] : []), `Will install trust root v${root.signed.version}.`, `Root fingerprint: sha256:${sha256(file.after)}`,
    ...report.sections.filter(section => ['root-members', 'delegations'].includes(section.kind)).flatMap(section => section.facts.map(fact => fact.text)),
    ...report.authorities.map(authority => authority.sentence),
    ...(root.signed.root.threshold === 1 ? ['One-person root: there is no independent check.'] : [])].join('\n');
  if (prepared.plan.operation === 'install') result.remediationArgv = ['aiwg', 'verify', 'trust', 'bootstrap',
    ...(args[0] === 'trust' ? args.slice(2) : args).filter(arg => !['--dry-run', '--json'].includes(arg))];
}
