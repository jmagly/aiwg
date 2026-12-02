import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../../..');
const exactFollowUp = /npm install [^\n]*--no-save[^\n]*/g;

describe('exact-version follow-up installs keep the locked graph', () => {
  const sources: Array<[string, string]> = [
    ['package.json features:sqlite', JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts['features:sqlite']],
    ...['.gitea/workflows', '.github/workflows'].flatMap(dir => readdirSync(join(root, dir))
      .filter(name => /\.ya?ml$/.test(name))
      .map((name): [string, string] => [`${dir}/${name}`, readFileSync(join(root, dir, name), 'utf8')])),
  ];

  it('finds the known follow-up installs', () => {
    expect(sources.filter(([, text]) => text.match(exactFollowUp)).map(([name]) => name)).toEqual(expect.arrayContaining([
      'package.json features:sqlite', '.gitea/workflows/build-plugins.yml',
      '.gitea/workflows/fortemi-shard-conformance.yml', '.gitea/workflows/storage-server-conformance.yml',
    ]));
  });

  // --package-lock=false re-resolved 64 locked packages from the registry, and
  // --min-release-age=0 let versions published minutes earlier into CI.
  it.each(sources)('%s', (_name, text) => {
    for (const command of text.match(exactFollowUp) ?? []) {
      expect(command).not.toMatch(/--package-lock=false|--no-package-lock|--min-release-age/);
    }
  });
});
