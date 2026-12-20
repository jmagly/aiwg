// Keep every threat-table test citation tied to an existing file and verbatim title.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const page = resolve('docs/security/tiered-authorization-threat-model.md');
const markdown = readFileSync(page, 'utf8');
const table = markdown.split('## Threat and mitigation coverage\n')[1]?.split('\n## ')[0] ?? '';
const rows = table.split('\n').filter(line => /^\| C\d+ /u.test(line));

describe('threat model evidence citations', () => {
  it('retains the coverage table with unique threat identifiers', () => {
    const ids = rows.map(row => row.match(/^\| (C\d+) /u)![1]);
    expect(ids).toContain('C1');
    expect(ids).toContain('C51');
    expect(new Set(ids).size).toBe(rows.length);
  });

  it.each(rows.map(row => [row.match(/^\| (C\d+) /u)![1], row]))(
    '%s cites existing test files and verbatim titles, or explicitly marks uncovered evidence', (_id, row) => {
      const evidence = row.split('|')[3];
      const links = [...evidence.matchAll(/\[[^\]]+\]\(([^)]+)\)/gu)];
      if (!links.length) expect(evidence.toLowerCase()).toContain('**uncovered**');
      for (const [index, link] of links.entries()) {
        const target = resolve(dirname(page), link[1]);
        expect(link[1], row).toMatch(/\.test\.(?:ts|mjs|js)$|\.uat\.ts$/u);
        expect(existsSync(target), `${_id}: ${link[1]}`).toBe(true);
        const source = readFileSync(target, 'utf8');
        const segment = evidence.slice(link.index! + link[0].length, links[index + 1]?.index);
        const titles = [...segment.matchAll(/`([^`]+)`/gu)].map(match => match[1]);
        if (!titles.length) expect(segment.toLowerCase(), `${_id}: ${link[1]}`).toContain('**uncovered**');
        for (const title of titles) expect(source.includes(title), `${_id}: ${link[1]}: ${title}`).toBe(true);
      }
    },
  );
});
