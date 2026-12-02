// Validates runbook script declarations and prepares a payload without executing it.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const libraryName = /^[A-Za-z0-9_.-]+\.sh$/;
const digest = text => `sha256:${createHash('sha256').update(text).digest('hex')}`;

function regularFile(file) {
  const resolved = realpathSync(file);
  if (!statSync(resolved).isFile()) throw new Error(`Not a regular file: ${file}`);
  return resolved;
}

/** Only the initial blank/comment header declares metadata; script bodies are opaque. */
export function parseRunbookMarkers(source) {
  const requires = [];
  let runAs;
  for (const line of source.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!/^\s*(#|$)/.test(line)) break;
    if (!/^\s*#\s*aiwg-(requires|run-as)\b/.test(line)) continue;
    const marker = /^\s*#\s*aiwg-(requires|run-as):\s*(.*?)\s*$/.exec(line);
    if (!marker) throw new Error(`Malformed runbook marker: ${line.trim()}`);
    const [, kind, value] = marker;
    if (kind === 'requires') {
      if (!libraryName.test(value)) throw new Error(`Invalid aiwg-requires: ${value}`);
      requires.push(value);
    } else {
      if (value !== 'root') throw new Error(`Invalid aiwg-run-as: ${value}`);
      runAs = value;
    }
  }
  return { requires, runAs };
}

/** Resolve every dependency before returning any payload; never invoke a shell. */
export function prepareRunbookScript(scriptPath, configuredUser) {
  if (typeof configuredUser !== 'string' || !configuredUser.trim()) {
    throw new Error('A configured execution user is required');
  }
  const script = regularFile(scriptPath);
  const directory = dirname(script);
  const source = readFileSync(script, 'utf8');
  const markers = parseRunbookMarkers(source);
  const paths = markers.requires.map(name => {
    const file = regularFile(resolve(directory, name));
    const location = relative(directory, file);
    if (location === '..' || location.startsWith(`..${sep}`) || isAbsolute(location)) {
      throw new Error(`aiwg-requires escapes script directory: ${name}`);
    }
    return { name, path: file };
  });
  const contents = paths.map(library => readFileSync(library.path, 'utf8'));
  const payload = contents.map(content => `${content}\n`).join('') + source;
  return {
    plan: {
      script,
      libraries: paths.map((library, index) => ({ ...library, digest: digest(contents[index]) })),
      runAs: markers.runAs ?? configuredUser,
      command: markers.runAs === 'root' ? ['sudo', '-n', 'bash', '-s'] : ['bash', '-s'],
      payloadDigest: digest(payload),
    },
    payload,
  };
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: node runbook-script.mjs <script> <configured-user>');
    process.stdout.write(`${JSON.stringify(prepareRunbookScript(process.argv[2], process.argv[3]))}\n`);
  } catch (error) {
    process.stderr.write(`Runbook refused: ${error.message}\n`);
    process.exitCode = 1;
  }
}
