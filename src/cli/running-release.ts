// The release whose modules this process loaded, read once before an update can replace the files.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function readRunningRelease(): string | undefined {
  let directory = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    try {
      const manifest = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
      if (manifest.name === 'aiwg' || manifest.name === '@aiwg/cli') return manifest.version;
    } catch { /* keep walking */ }
    const parent = path.dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

export const RUNNING_RELEASE = readRunningRelease();
