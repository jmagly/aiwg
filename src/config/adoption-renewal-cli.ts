// Headless public plan preparation; this route never applies policies or accepts host authority.
import { isAbsolute } from 'node:path';
import { prepareAdoptionRenewal, type AdoptionRenewalSource } from './adoption-renewal.js';
import { publishPublicFile } from '../security/trust-public-io.js';
import { canonicalJson } from '../security/artifact-trust.js';
import { renewalDigest } from './adoption-renewal-inputs.js';
import { hostResult } from '../security/trust-authoring-report.js';
import { validateShape } from '../effects/host-registry/schema.mjs';

export async function prepareAdoptionRenewalArgs(args: string[]): Promise<void> {
  const sources: AdoptionRenewalSource[] = [], globals = new Map<string, string>();
  let group: Map<string, string> | undefined;
  const groups: Map<string, string>[] = [];
  for (let index = 1; index < args.length; index++) {
    const flag = args[index];
    if (['--prepare-adoption-renewal', '--dry-run'].includes(flag)) {
      if (globals.has(flag)) throw new Error(`Duplicate renewal flag: ${flag}`);
      globals.set(flag, 'true'); continue;
    }
    if (!['--key', '--out', '--target', '--reviewed-at', '--expires-at', '--expected-policy-digest'].includes(flag)) throw new Error(`Unknown renewal flag: ${flag}`);
    const value = args[++index];
    if (!value || value.startsWith('--') || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(`Missing or invalid renewal flag value: ${flag}`);
    if (flag === '--target') { group = new Map(); groups.push(group); }
    const owner = ['--key', '--out'].includes(flag) ? globals : group;
    if (!owner || owner.has(flag)) throw new Error(`Misplaced or duplicate renewal flag: ${flag}`);
    owner.set(flag, value);
  }
  if (globals.get('--key') !== 'authorization.hitl' || !globals.has('--dry-run') || !globals.has('--prepare-adoption-renewal')
    || !isAbsolute(globals.get('--out') ?? '')) throw new Error('Renewal preparation requires --key authorization.hitl --out ABS --dry-run');
  for (const group of groups) {
    if (group.size !== 4) throw new Error('Each renewal target needs reviewed-at, expires-at and expected-policy-digest');
    sources.push({ target: group.get('--target')!, reviewedAt: group.get('--reviewed-at')!,
      expiresAt: group.get('--expires-at')!, expectedPolicyDigest: group.get('--expected-policy-digest')! });
  }
  const { appendix } = await prepareAdoptionRenewal(sources);
  const bytes = Buffer.from(`${canonicalJson(appendix)}\n`), file = globals.get('--out')!;
  const result = hostResult('policy-renew', 'ADOPTION_RENEWAL_PREPARED');
  result.status = 'draft';
  result.proposal = { kind: 'admin-repair', operatorPath: file, digest: renewalDigest(bytes), byteLength: bytes.length };
  validateShape('output', result);
  publishPublicFile(file, bytes);
  console.log(JSON.stringify(result));
}
