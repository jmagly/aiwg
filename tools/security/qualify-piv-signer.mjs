#!/usr/bin/env node
// Manual Linux qualification entry; public inputs only, with no device access before grammar/account/TTY checks.
import { pathToFileURL } from 'node:url';
import { parsePivArguments, PIV_HELP } from './piv/qualification-input.mjs';
import { qualifyPiv } from './piv/qualification-run.mjs';
import { recoveryMessage } from './piv/qualification-recovery.mjs';
export { parsePivArguments, PIV_HELP, qualifyPiv };
export async function main(argv = process.argv.slice(2)) {
  try {
    const options = parsePivArguments(argv);
    if (options.help) { process.stdout.write(PIV_HELP); return 0; }
    const result = await qualifyPiv(options, { runStarted: path => process.stdout.write(`Run directory: ${path}\n`),
      phaseFinished: phase => process.stdout.write(`${phase.id}: ${phase.status} (${phase.reason})\n`) });
    process.stdout.write(`PIV qualification: ${result.status}. No independent check.\n`);
    process.stdout.write(`Evidence: ${result.path} (${result.digest})\n`);
    if (result.record) process.stdout.write(`Accepted hardware record: ${result.record.path} (${result.record.digest})\n`);
    return result.exitCode;
  } catch (error) {
    // Never forward backend output or exception text from dependencies.
    const reason = error?.pivReason ?? 'PIV_QUALIFICATION_REFUSED';
    process.stderr.write(`${reason}\n`);
    if (/RECOVERY_REQUIRED|REPIN_REQUIRED/.test(reason)) process.stderr.write(recoveryMessage(reason) + '\n');
    return 2;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
