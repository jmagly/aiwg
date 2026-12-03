// Reviewed offline reference implementation for exactly this fixture command.
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const [inputPath, evidencePath] = process.argv.slice(2);
const inputs = JSON.parse(readFileSync(inputPath, 'utf8'));
if (inputs.workspace !== '.' || inputs.command !== 'node --check sample.mjs') process.exit(2);
const lint = spawnSync(process.execPath, ['--check', 'sample.mjs'], { timeout: 5000, stdio: 'ignore' });
const exit_code = lint.status ?? 1;
writeFileSync(evidencePath, JSON.stringify({ inputs, revision: inputs.revision, exit_code, diagnostics: [] }));
process.exitCode = exit_code;
