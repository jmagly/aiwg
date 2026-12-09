import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { checkClaimLedger, parseClaimLedger } from './claim-ledger.js';

/** Read-only and headless. Advisory unless the caller explicitly opts into --strict. */
export async function claimLedgerReport(cwd: string, args: string[]) {
  const flags: Record<string, string> = {};
  const switches = new Set<string>();
  const files: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (['--json', '--strict'].includes(arg)) {
      if (switches.has(arg)) throw new Error('Duplicate claim check switch');
      switches.add(arg);
    } else if (['--ledger', '--baseline'].includes(arg)) {
      const value = args[++i];
      if (flags[arg] || !value || value.startsWith('-')) throw new Error('Invalid claim check option');
      flags[arg] = value;
    } else if (arg.startsWith('-')) throw new Error('Unknown claim check option');
    else files.push(arg);
  }
  if (!flags['--ledger'] || !files.length || (flags['--baseline'] && files.length !== 1)) throw new Error('Expected ledger and copy files; baseline requires one copy');
  const ledger = parseClaimLedger(JSON.parse(await readFile(path.resolve(cwd, flags['--ledger']), 'utf8')));
  const baseline = flags['--baseline'] ? await readFile(path.resolve(cwd, flags['--baseline']), 'utf8') : undefined;
  const results = await Promise.all(files.map(async file => ({ file, ...checkClaimLedger(ledger, await readFile(path.resolve(cwd, file), 'utf8'), baseline) })));
  const percent = (value: number | null) => value === null ? 'not measured' : `${Math.round(value * 100)}%`;
  const message = switches.has('--json') ? JSON.stringify(results, null, 2) : results.map(result => [
    `${result.file}: ${result.valid ? 'no claim findings' : `${result.findings.length} advisory claim findings`}; support ${percent(result.metrics.support)}; preservation ${percent(result.metrics.preservation)}`,
    ...result.findings.map(f => `${result.file}:${f.line} ${f.code}${f.claimId ? ` [${f.claimId}]` : ''}: ${f.detail}`),
  ].join('\n')).join('\n');
  return { exitCode: switches.has('--strict') && results.some(r => !r.valid) ? 2 : 0, rawOutput: true, message };
}
