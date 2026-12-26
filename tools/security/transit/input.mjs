// Closed public-input grammar; help never imports the runtime or opens a connection.
import { isAbsolute, normalize } from 'node:path';
export const refuse = code => { throw Object.assign(new Error(code), { transitReason: code }); };
export const HELP = `Usage: node tools/security/qualify-transit.mjs --workspace ABS --provider-ref ID --subsystem job --evidence-dir ABS --operator LABEL --interactive

Optional advanced OpenBao qualification. File routine and separate file approval
keys remain the default and need no transit qualification.
Register an unqualified transit provider and its protected credential inputs first.
Choose a dormant subsystem for initial enrollment, or a bound subsystem for stale
evidence requalification. A still-valid qualification refuses. Requalification
preserves routine bindings, key pins and ledgers and names every bound consumer.
Run in a foreground terminal as the registered account. No credentials in flags.
Review the non-destructive probes, type qualify-transit to start, then review the
public report and type accept-qualification within ten minutes of measurement start.
The existing register --record-kind qualification writer publishes the accepted
record. Enrollment is a separate operator action. --help makes no network requests.
Terminal-or-grant asks a third confirmation for the full plan digest. Grant-required
saves the accepted record and prints a record-kind qualification --dry-run preview,
then per-project aiwg_authorization_grant_request commands for its saved plan digest.
One consumer applies register --workspace ABS --grant "$GRANT"; multiple grant-required
consumers confirm grants in each workspace, then apply --authorize "$PLAN".
Mixed grant-required and terminal-or-grant consumers refuse before measurement
with TRANSIT_MIXED_ADMIN_POLICIES, naming the projects and policies.
Status not-yet-registered exits 0. Final registration failures print the saved path.
Evidence directory must already exist, be account-owned mode 0700, and have safe
ancestors. Evidence contains public measurements and digests, never credentials.
It must be outside ~/.config/aiwg and every workspace .aiwg control tree.
From a source checkout run npm run build:cli first (dist/); packages include it.
AppRole needs at least nine available SecretID uses for this run, plus enrollment.
No retries. Fixed probes include route help, invalid export/version reads, an
unrelated metadata read, and reasserting exportable=false. See trust-reference.md.
`;
export function parseTransitArguments(argv) {
  if (argv.length === 1 && argv[0] === '--help') return { help: true };
  const values = ['workspace', 'provider-ref', 'subsystem', 'evidence-dir', 'operator'], result = {};
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].slice(2);
    if (!argv[i].startsWith('--') || ![...values, 'interactive'].includes(name) || Object.hasOwn(result, name)) refuse('TRANSIT_ARGUMENTS_INVALID');
    if (name === 'interactive') result[name] = true;
    else {
      const value = argv[++i];
      if (!value || value.startsWith('--') || /[\x00-\x1f\x7f]/.test(value)) refuse('TRANSIT_ARGUMENTS_INVALID');
      result[name] = value;
    }
  }
  if (values.some(name => !result[name]) || !result.interactive) refuse('TRANSIT_INTERACTIVE_ARGUMENTS_REQUIRED');
  for (const name of ['workspace', 'evidence-dir']) if (!isAbsolute(result[name]) || normalize(result[name]) !== result[name]) refuse('TRANSIT_ABSOLUTE_PATH_REQUIRED');
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(result['provider-ref'])
    || !['review', 'job', 'delivery', 'custom'].includes(result.subsystem)
    || !/^[\p{L}\p{N} ._@-]{1,80}$/u.test(result.operator)) refuse('TRANSIT_ARGUMENTS_INVALID');
  return result;
}
