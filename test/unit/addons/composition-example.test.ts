import { readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mkdtemp } from '../../helpers/temp-dir.js';
import compositionExample from '../../../agentic/code/addons/composition-engine/commands/composition-example.mjs';

const fixtures = resolve('agentic/code/addons/composition-engine/fixtures');
const names = (await readdir(fixtures)).filter(name => name.endsWith('.json') && name !== 'empty-catalog.json').map(name => name.slice(0, -5));

describe('composition example name selection (#4672)', () => {
  it.each(names)('prints the shipped %s example by name', async name => {
    const result = await compositionExample([name], { cwd: process.cwd() });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.message)).toEqual(JSON.parse(await readFile(join(fixtures, `${name}.json`), 'utf8')));
  });

  it.each(names)('copies %s with --output before and after its name', async name => {
    const cwd = await mkdtemp(join(tmpdir(), 'aiwg-composition-example-'));
    for (const args of [[name, '--output', 'after.json'], ['--output', 'before.json', name]]) {
      const result = await compositionExample(args, { cwd });
      expect(result.exitCode).toBe(0);
      const output = args[args.indexOf('--output') + 1];
      expect(await readFile(join(cwd, output), 'utf8')).toBe(await readFile(join(fixtures, `${name}.json`), 'utf8'));
    }
  });

  it('rejects unknown names with and without --output', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'aiwg-composition-unknown-'));
    for (const args of [['missing'], ['missing', '--output', 'out.json'], ['--output', 'out.json', 'missing']]) {
      expect(await compositionExample(args, { cwd })).toMatchObject({ exitCode: 2, message: expect.stringContaining("Unknown example 'missing'") });
    }
  });

  it('defaults to linear-flow when no name is supplied', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'aiwg-composition-default-'));
    expect(JSON.parse((await compositionExample([], { cwd })).message).metadata.name).toBe('linear-flow');
    expect((await compositionExample(['--output', 'out.json'], { cwd })).exitCode).toBe(0);
    expect(JSON.parse(await readFile(join(cwd, 'out.json'), 'utf8')).metadata.name).toBe('linear-flow');
  });
});
