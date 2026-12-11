// Clean child environments must retain the lane's temporary-directory ownership.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';
import { globSync } from 'glob';
import { afterEach, expect, it, vi } from 'vitest';
import { childTempEnv } from '../../helpers/child-temp-env.mjs';

const testRoot = path.resolve(import.meta.dirname, '../..');
const tempKeys = ['TMPDIR', 'TMP', 'TEMP'];
afterEach(() => vi.unstubAllEnvs());

function missingTempEnv(source) {
  const ast = ts.createSourceFile('fixture.ts', source, ts.ScriptTarget.Latest, true);
  const lines = [];
  function visit(node) {
    if (ts.isObjectLiteralExpression(node)) {
      // Expected output objects describe product policy rather than launch children.
      const parent = node.parent;
      const expected = ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression)
        && ['toEqual', 'toStrictEqual', 'toMatchObject'].includes(parent.expression.name.text);
      // Installation metadata declares an approved worker policy, outside test launch options.
      const scopedInstallation = ts.isPropertyAssignment(parent) && parent.name.getText(ast) === 'environment'
        && ts.isObjectLiteralExpression(parent.parent)
        && ['adapter', 'executable'].every(name => parent.parent.properties.some(property => property.name?.getText(ast) === name));
      const properties = node.properties.filter(ts.isPropertyAssignment);
      const inheritsPath = properties.some(property => property.name.getText(ast).replace(/['"]/g, '') === 'PATH'
        && /process\s*\.\s*env\s*\.\s*PATH\b/.test(property.initializer.getText(ast)));
      const explicitTemp = properties.some(property => property.name.getText(ast).replace(/['"]/g, '') === 'TMPDIR');
      const inheritsTemp = node.properties.filter(ts.isSpreadAssignment).some(property =>
        /^(?:process\s*\.\s*env|childTempEnv\s*\(\s*\))$/.test(property.expression.getText(ast)));
      if (inheritsPath && !explicitTemp && !inheritsTemp && !expected && !scopedInstallation) {
        lines.push(ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return lines;
}

it.each(Array.from({ length: 8 }, (_, mask) => mask))('copies exactly the set temp variables (mask %i)', mask => {
  for (const [index, key] of tempKeys.entries()) vi.stubEnv(key, mask & (1 << index) ? `/lane/${key}` : undefined);
  vi.stubEnv('UNRELATED_SECRET', 'must-not-copy');
  expect(childTempEnv()).toEqual(Object.fromEntries(tempKeys
    .filter((_, index) => mask & (1 << index)).map(key => [key, `/lane/${key}`])));
});

it('preserves a set empty value', () => {
  for (const key of tempKeys) vi.stubEnv(key, '');
  expect(childTempEnv()).toEqual({ TMPDIR: '', TMP: '', TEMP: '' });
});

it('keeps a real child in the lane directory and allows an explicit child override', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aiwg-child-temp-env-'));
  const lane = path.join(root, 'lane');
  const override = path.join(root, 'override');
  fs.mkdirSync(lane); fs.mkdirSync(override);
  try {
    for (const key of tempKeys) vi.stubEnv(key, lane);
    const run = env => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
      "import os from 'node:os'; console.log(JSON.stringify({ directory: os.tmpdir(), TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP }));",
    ], { env, encoding: 'utf8', timeout: 5_000 }));
    expect(run({ ...childTempEnv() })).toEqual({ directory: lane, TMPDIR: lane, TMP: lane, TEMP: lane });
    const overrides = { TMPDIR: override, ...(process.platform === 'win32' ? { TEMP: override } : {}) };
    expect(run({ ...childTempEnv(), ...overrides })).toEqual({ directory: override, TMP: lane, TEMP: lane, ...overrides });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

it.each([
  'const env = { PATH: process.env.PATH };',
  'spawn(node, [], { env: { HOME: home, PATH: process.env.PATH ?? "" } });',
  'spawn(executable, [], { adapter, executable, env: { PATH: process.env.PATH } });',
  'const env = { PATH: process.env.PATH, nested: { ...childTempEnv() } };',
  'const first = { PATH: process.env.PATH, TMPDIR: root }; const second = { PATH: process.env.PATH };',
])('catches a missing spread per object: %s', source => {
  expect(missingTempEnv(source)).toHaveLength(1);
});

it.each([
  'const env = { ...childTempEnv(), PATH: process.env.PATH };',
  'const env = { PATH: process.env.PATH, TMPDIR: root };',
  'const env = { ...process.env, PATH: process.env.PATH };',
  'expect(observed).toMatchObject({ PATH: process.env.PATH });',
  'const installation = { adapter, executable, environment: { PATH: process.env.PATH } };',
  '// const env = { PATH: process.env.PATH };',
  'const fixture = "{ PATH: process.env.PATH }";',
])('accepts inheritance, explicit overrides and source fixtures: %s', source => {
  expect(missingTempEnv(source)).toEqual([]);
});

it('forwards lane temp variables in every clean environment that inherits PATH', () => {
  const offenders = [];
  for (const relative of globSync('**/*.{ts,tsx,js,jsx,mjs,mts,cjs,cts}', { cwd: testRoot })) {
    const source = fs.readFileSync(path.join(testRoot, relative), 'utf8');
    if (!/process\s*\.\s*env\s*\.\s*PATH\b/.test(source)) continue;
    for (const line of missingTempEnv(source)) offenders.push(`${relative}:${line}`);
  }
  expect(offenders, 'Spread childTempEnv() into each clean child env before explicit overrides').toEqual([]);
});
