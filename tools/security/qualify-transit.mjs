#!/usr/bin/env node
// Foreground optional transit qualification; public inputs only and network-free help.
import { pathToFileURL } from 'node:url';
import { HELP, parseTransitArguments } from './transit/input.mjs';
export { HELP, parseTransitArguments };
export async function qualifyTransit(options, dependencies) {
  return (await import('./transit/run.mjs')).qualifyTransit(options, dependencies);
}
export async function main(argv = process.argv.slice(2), dependencies) {
  try {
    const options = parseTransitArguments(argv);
    if (options.help) { process.stdout.write(HELP); return 0; }
    const result = await qualifyTransit(options, dependencies);
    process.stdout.write(`${JSON.stringify(result.report, null, 2)}\nTransit qualification: ${result.status}\nEvidence: ${result.path} (${result.digest})\n`);
    if (result.record) process.stdout.write(`Accepted record: ${result.record.path} (${result.record.digest})\n`);
    if (result.registrationCommand) process.stdout.write(`Not yet registered. Preview the qualification record:\n${result.registrationPreviewCommand}\nObtain a grant for that saved plan digest, set GRANT to its ID, then apply:\n${result.registrationCommand}\n`);
    return result.exitCode;
  } catch (error) {
    if (error.savedRecord) process.stdout.write(`Accepted record (not yet registered): ${error.savedRecord.path} (${error.savedRecord.digest})\nPreview: ${error.registrationPreviewCommand}\nObtain a grant for that saved plan digest, set GRANT to its ID, then apply:\n${error.registrationCommand}\n`);
    // Never echo dependency exception text, response bodies, URLs or credentials.
    const code = error?.transitReason ?? (/^[A-Z][A-Z0-9_]+$/.test(error?.message ?? '') ? error.message : 'TRANSIT_QUALIFICATION_REFUSED');
    process.stderr.write(`${code}\n`); return 2;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
