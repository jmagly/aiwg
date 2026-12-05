import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error Shipped JavaScript module has no declaration file.
import { checkProjection, digest } from '../../../tools/ralph-external/lib/worker-tree-projection.mjs';

let tree: string;
beforeEach(async () => {
  tree = await mkdtemp(path.join(tmpdir(), 'aiwg-projection-drift-'));
  await mkdir(path.join(tree, '.aiwg'));
});
afterEach(async () => { await rm(tree, { recursive: true, force: true }); });
const baseline = () => ({ version: '1', installed: {
  bundle: { version: 'old', installedAt: '2026-11-25T20:15:10.529Z', source: 'bundled',
    deployedTo: { codex: { agents: 1 } } },
}, parallelism: { clis: { codex: { extraWritableRoots: ['/original', '/second'] } } },
effects: { keyProvider: { account: 'original' } } });
const configPath = '.aiwg/aiwg.config';
function receipt(value: unknown = baseline(), relative = configPath, before: string | null = null) {
  const content = JSON.stringify(value, null, 2) + '\n';
  return { relative, content, digest: digest(content), before, tracked: false };
}
async function check(value: unknown, file = receipt()) {
  await writeFile(path.join(tree, file.relative), JSON.stringify(value));
  return checkProjection(tree, [file]);
}

describe('worker projection installation stamp drift (#4638)', () => {
  it('allows only existing installation stamps and compares object structure without key order/formatting', async () => {
    const value = baseline();
    value.installed.bundle.version = 'new';
    value.installed.bundle.installedAt = '2026-12-02T01:04:04.866Z';
    const reordered = Object.fromEntries(Object.entries(value).reverse());
    reordered.installed = { bundle: Object.fromEntries(Object.entries(value.installed.bundle).reverse()) };
    await expect(check(reordered)).resolves.toBeUndefined();
  });

  it.each([
    ['root version', (v: any) => { v.version = 'new'; }, '#/version'],
    ['source', (v: any) => { v.installed.bundle.source = 'operator'; }, '#/installed/bundle/source'],
    ['counts', (v: any) => { v.installed.bundle.deployedTo.codex.agents = 2; }, '#/installed/bundle/deployedTo/codex/agents'],
    ['manifest', (v: any) => { v.installed.bundle.manifestHash = 'operator'; }, '#/installed/bundle/manifestHash'],
    ['keys', (v: any) => { v.effects.keyProvider.account = 'operator'; }, '#/effects/keyProvider/account'],
    ['array order', (v: any) => { v.parallelism.clis.codex.extraWritableRoots.reverse(); }, '#/parallelism/clis/codex/extraWritableRoots/0'],
    ['array length', (v: any) => { v.parallelism.clis.codex.extraWritableRoots.pop(); }, '#/parallelism/clis/codex/extraWritableRoots/1'],
    ['array type', (v: any) => { v.parallelism.clis.codex.extraWritableRoots = {}; }, '#/parallelism/clis/codex/extraWritableRoots'],
    ['record addition', (v: any) => { v.installed.other = { version: 'new' }; }, '#/installed/other'],
    ['record deletion', (v: any) => { delete v.installed.bundle; }, '#/installed/bundle'],
    ['stamp deletion', (v: any) => { delete v.installed.bundle.version; }, '#/installed/bundle/version'],
    ['stamp object', (v: any) => { v.installed.bundle.version = { secret: 'operator' }; }, '#/installed/bundle/version'],
    ['stamp null', (v: any) => { v.installed.bundle.installedAt = null; }, '#/installed/bundle/installedAt'],
    ['stamp number', (v: any) => { v.installed.bundle.version = 2; }, '#/installed/bundle/version'],
    ['stamp empty', (v: any) => { v.installed.bundle.version = ''; }, '#/installed/bundle/version'],
    ['installation shape', (v: any) => { v.installed = []; }, '#/installed'],
  ])('blocks %s with a JSON path', async (_name, edit, pointer) => {
    const value = baseline();
    edit(value);
    await expect(check(value)).rejects.toThrow(`target drift: ${configPath}${pointer}`);
  });

  it('does not exempt newly added stamp fields', async () => {
    const before: any = baseline();
    delete before.installed.bundle.installedAt;
    await expect(check(baseline(), receipt(before))).rejects.toThrow('#/installed/bundle/installedAt');
  });

  it('reports every differing path, escapes pointer segments and never prints leaf values', async () => {
    const value: any = baseline();
    value.installed.bundle.version = 'new';
    value.installed.bundle.source = 'SECRET_ONE';
    value['a/b~c'] = 'SECRET_TWO';
    value.effects.keyProvider.account = 'SECRET_THREE';
    await expect(check(value)).rejects.toMatchObject({
      message: `target drift: ${configPath}#/a~1b~0c, ${configPath}#/effects/keyProvider/account, ${configPath}#/installed/bundle/source; retained operator content`,
    });
  });

  it.each([configPath, 'models.json'])('blocks malformed, missing and non-object %s without parser values', async relative => {
    const file = receipt(baseline(), relative);
    await expect(checkProjection(tree, [file])).rejects.toThrow(`target drift: ${relative}#;`);
    await writeFile(path.join(tree, relative), '{"SECRET": invalid}');
    await expect(checkProjection(tree, [file])).rejects.toMatchObject({
      message: `target drift: ${relative}#; retained operator content`,
    });
    await expect(check(null, file)).rejects.toThrow(`target drift: ${relative}#;`);
    await expect(check(1, file)).rejects.toThrow(`target drift: ${relative}#;`);
  });

  it('keeps models.json byte-exact, with no installation stamp exemptions', async () => {
    const file = receipt(baseline(), 'models.json');
    await writeFile(path.join(tree, file.relative), file.content);
    await expect(checkProjection(tree, [file])).resolves.toBeUndefined();
    await expect(check(baseline(), file)).rejects.toThrow('target drift: models.json#;');
    const value = baseline();
    value.installed.bundle.version = 'new';
    await expect(check(value, file)).rejects.toThrow('models.json#/installed/bundle/version');
  });

  it('accepts the original baseline only during incomplete preparation', async () => {
    const original = '{"version":"1"}';
    const file = receipt(baseline(), configPath, digest(original));
    await writeFile(path.join(tree, configPath), original);
    await expect(checkProjection(tree, [file], true)).resolves.toBeUndefined();
    await expect(checkProjection(tree, [file])).rejects.toThrow('target drift:');
    await rm(path.join(tree, configPath));
    await expect(checkProjection(tree, [receipt()], true)).resolves.toBeUndefined();
  });
});
