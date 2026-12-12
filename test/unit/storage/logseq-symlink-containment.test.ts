import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { LogseqAdapter } from '../../../src/storage/backends/logseq.js';

describe('Logseq realpath containment (#4892)', () => {
  let temp: string, graph: string, outside: string, adapter: LogseqAdapter;
  beforeEach(async () => {
    temp = await mkdtemp(join(tmpdir(), 'logseq-containment-'));
    graph = join(temp, 'graph');
    outside = join(temp, 'graph-outside');
    await mkdir(join(graph, 'logseq'), { recursive: true });
    await mkdir(outside);
    await writeFile(join(outside, 'existing.md'), 'outside');
    await writeFile(join(graph, 'logseq', 'config.edn'), 'config');
    await symlink(outside, join(graph, 'escape'), 'dir');
    await symlink(join(outside, 'existing.md'), join(graph, 'file.md'));
    await symlink(join(graph, 'logseq'), join(graph, 'config-alias'), 'dir');
    adapter = new LogseqAdapter({ type: 'logseq', graph, useApi: false });
    await adapter.init();
  });
  afterEach(async () => { await rm(temp, { recursive: true, force: true }); });

  it.each(['escape/existing.md', 'file.md', 'escape/missing/deep/note.md'])(
    'refuses read, write, delete and list through %s', async (path) => {
      await expect(adapter.read(path)).rejects.toThrow(/escapes graph root/);
      await expect(adapter.write(path, 'changed')).rejects.toThrow(/escapes graph root/);
      await expect(adapter.delete(path)).rejects.toThrow(/escapes graph root/);
      await expect(adapter.list(path)).rejects.toThrow(/escapes graph root/);
      expect(await readFile(join(outside, 'existing.md'), 'utf8')).toBe('outside');
      await expect(access(join(outside, 'missing'))).rejects.toThrow();
    },
  );

  it('protects graph config through aliases, including missing descendants', async () => {
    for (const path of ['config-alias/config.edn', 'config-alias/new/deep/note.md']) {
      await expect(adapter.read(path)).rejects.toThrow(/refusing to operate on logseq\//);
      await expect(adapter.write(path, 'changed')).rejects.toThrow(/refusing to operate on logseq\//);
      await expect(adapter.delete(path)).rejects.toThrow(/refusing to operate on logseq\//);
      await expect(adapter.list(path)).rejects.toThrow(/refusing to operate on logseq\//);
    }
    expect(await readFile(join(graph, 'logseq', 'config.edn'), 'utf8')).toBe('config');
  });

  it('creates missing nested content and permits aliases that stay inside the graph', async () => {
    await adapter.write('pages/new/deep/note.md', '- safe');
    await symlink(join(graph, 'pages'), join(graph, 'pages-alias'), 'dir');
    expect(await adapter.read('pages-alias/new/deep/note.md')).toBe('- safe');
    expect((await adapter.list('')).map(entry => entry.path)).toEqual(['pages/new/deep/note.md']);
    await adapter.delete('pages-alias/new/deep/note.md');
    expect(await adapter.read('pages/new/deep/note.md')).toBeNull();
  });

  it('refuses dangling links that would create content outside the graph', async () => {
    await symlink(join(outside, 'new.md'), join(graph, 'dangling.md'));
    await symlink(join(outside, 'new-dir'), join(graph, 'dangling-dir'), 'dir');
    for (const path of ['dangling.md', 'dangling-dir/note.md']) {
      await expect(adapter.write(path, 'escaped')).rejects.toThrow();
      await expect(adapter.read(path)).rejects.toThrow();
      await expect(adapter.delete(path)).rejects.toThrow();
    }
    await expect(access(join(outside, 'new.md'))).rejects.toThrow();
    await expect(access(join(outside, 'new-dir'))).rejects.toThrow();
    expect(await adapter.list('')).toEqual([]);
  });

  it('refuses to replace or delete a final link even when it stays inside', async () => {
    await adapter.write('real.md', 'safe');
    await symlink(join(graph, 'real.md'), join(graph, 'inside.md'));
    expect(await adapter.read('inside.md')).toBe('safe');
    await expect(adapter.write('inside.md', 'changed')).rejects.toThrow(/symlink/);
    await expect(adapter.delete('inside.md')).rejects.toThrow(/symlink/);
    expect(await adapter.read('real.md')).toBe('safe');
  });

  it('keeps names that only begin with two dots, and roots created after first use', async () => {
    await adapter.write('..note.md', 'safe');
    expect(await adapter.read('..note.md')).toBe('safe');
    const late = join(temp, 'late');
    const later = new LogseqAdapter({ type: 'logseq', graph: late, useApi: false });
    expect(await later.read('a.md')).toBeNull();
    expect(await later.list('')).toEqual([]);
    await mkdir(late);
    await writeFile(join(late, 'a.md'), 'late');
    expect(await later.read('a.md')).toBe('late');
  });
});
