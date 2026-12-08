import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSchemaValidator, loadFixture, stripAnnotations, validateSchema } from './client.mjs';

const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
const validatorNames = ['validateRegisterPayload', 'validateEventEnvelope', 'validateDispatchPayload'];
const validPayloads = [
  stripAnnotations(loadFixture('register-happy').request.body),
  { event: 'mission.started', executor_id: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    mission_id: 'm-validator', ts: '2026-05-08T19:30:05.000Z', data: {} },
  stripAnnotations(loadFixture('dispatch-happy').dispatch.request.body),
];

// A fresh process keeps validator caches and injected failures out of other tests.
// HOME and all identity state live in this disposable fixture, even on setup failure.
function probeRegistry(failure = '', hoisted = false) {
  const state = mkdtempSync(join(tmpdir(), 'executor-validator-'));
  try {
    let modulePath = join(projectRoot, 'dist/src/serve/executor-registry.js');
    if (hoisted) {
      const dependencies = join(state, 'node_modules');
      const installed = join(dependencies, 'aiwg');
      mkdirSync(installed, { recursive: true });
      cpSync(join(projectRoot, 'package.json'), join(installed, 'package.json'));
      cpSync(join(projectRoot, 'schemas'), join(installed, 'schemas'), { recursive: true });
      cpSync(join(projectRoot, 'agentic/code/providers'), join(installed, 'agentic/code/providers'), { recursive: true });
      cpSync(join(projectRoot, 'vscode-extension/schemas'), join(installed, 'vscode-extension/schemas'), { recursive: true });
      cpSync(join(projectRoot, 'dist/src'), join(installed, 'dist/src'), {
        recursive: true, filter: path => !/\.(map|d\.ts)$/.test(path),
      });
      for (const entry of readdirSync(join(projectRoot, 'node_modules'))) {
        if (entry !== 'aiwg') symlinkSync(resolve(projectRoot, 'node_modules', entry), join(dependencies, entry));
      }
      modulePath = join(installed, 'dist/src/serve/executor-registry.js');
    }
    const output = execFileSync(process.execPath, ['--input-type=module', '--eval', String.raw`
      import fs from 'node:fs';
      import { registerHooks, syncBuiltinESMExports } from 'node:module';
      const [url, failure, state, payloadsJson] = process.argv.slice(1);
      const mod = await import(url);
      registerHooks({ resolve(specifier, context, nextResolve) {
        if ((failure === 'ajv' && /(^|\/)ajv\//.test(specifier)) ||
            (failure === 'formats' && /(^|\/)ajv-formats(\/|$)/.test(specifier))) {
          throw new Error('fixture ' + failure + ' unavailable');
        }
        return nextResolve(specifier, context);
      } });
      const read = fs.readFileSync;
      fs.readFileSync = function(path, ...args) {
        if (String(path).endsWith('/schemas/executor-v1.json')) {
          if (failure === 'schema-missing') throw new Error('fixture schema unavailable');
          if (failure === 'schema-invalid') return '{';
          if (failure === 'schema-compile') {
            const schema = JSON.parse(read.call(this, path, ...args));
            delete schema.$defs.dispatch_payload;
            return JSON.stringify(schema);
          }
        }
        return read.call(this, path, ...args);
      };
      syncBuiltinESMExports();
      const names = ${JSON.stringify(validatorNames)};
      const payloads = JSON.parse(payloadsJson);
      const registry = new mod.ExecutorRegistry(state + '/host-identities.json');
      try {
        const invalid = names.map(name => mod[name]({}));
        const valid = names.map((name, i) => mod[name](payloads[i]));
        const malformed = names.map((name, i) => mod[name]({ ...payloads[i],
          ...(i === 0 ? { executor_id: 'bad-uuid' } : i === 1 ? { ts: 'bad-date' } : { objective: 42 }) }));
        const registration = registry.register({});
        console.log(JSON.stringify({ invalid, valid, malformed, registration, size: registry.size,
          repeated: names.map(name => mod[name]({})) }));
      } finally { registry.shutdown(); }
    `, pathToFileURL(modulePath).href, failure, state, JSON.stringify(validPayloads)], {
      cwd: state, encoding: 'utf8', timeout: 30_000,
      env: { ...process.env, HOME: state, XDG_CONFIG_HOME: join(state, '.config'),
        AIWG_EXECUTOR_IDENTITY_STORE: join(state, 'identities.json') },
    });
    return JSON.parse(output);
  } finally { rmSync(state, { recursive: true, force: true }); }
}

describe('built executor registry validation (#4854)', () => {
  it.each([false, true])('enforces schemas with hoisted dependencies=%s', hoisted => {
    const result = probeRegistry('', hoisted);
    for (let i = 0; i < validatorNames.length; i++) {
      expect(result.invalid[i].valid, validatorNames[i]).toBe(false);
      expect(JSON.parse(result.invalid[i].errors)).toEqual(expect.arrayContaining([
        expect.objectContaining({ keyword: 'required' }),
      ]));
      expect(result.valid[i], validatorNames[i]).toEqual({ valid: true, errors: '' });
      expect(result.malformed[i].valid, validatorNames[i]).toBe(false);
    }
    expect(result.registration).toMatchObject({ status: 400, error: expect.stringContaining('required') });
    expect(result.size).toBe(0);
  });

  it.each(['ajv', 'formats', 'schema-missing', 'schema-invalid', 'schema-compile'])(
    'fails closed when validator setup fails: %s', failure => {
      const result = probeRegistry(failure);
      for (const validation of [...result.invalid, ...result.valid, ...result.repeated]) {
        expect(validation).toEqual({ valid: false, errors: expect.stringMatching(/Executor schema validation unavailable: .+/) });
      }
      expect(result.registration).toMatchObject({ status: 400, error: expect.stringContaining('validation unavailable') });
      expect(result.size).toBe(0);
    },
  );
});

describe('executor conformance validator evidence', () => {
  it('rejects unresolvable schema references as setup failures', () => {
    expect(() => validateSchema('executor.aiwg.io/v1#/$defs/no_such_definition', {}))
      .toThrow(/resolve reference/);
  });

  it('rejects malformed schemas instead of accepting all instances', () => {
    expect(() => createSchemaValidator({ type: 'not-a-json-schema-type' }))
      .toThrow(/schema is invalid/);
  });

  it('enforces required fields and UUID formats on actual registration payloads', () => {
    const payload = stripAnnotations(loadFixture('register-happy').request.body);
    const ref = 'executor.aiwg.io/v1#/$defs/register_payload';
    expect(validateSchema(ref, payload)).toEqual({ valid: true, errors: '' });
    const { executor_id, ...missingIdentity } = payload;
    const missing = validateSchema(ref, missingIdentity);
    expect(missing.valid).toBe(false);
    expect(JSON.parse(missing.errors)).toEqual(expect.arrayContaining([
      expect.objectContaining({ keyword: 'required', params: { missingProperty: 'executor_id' } }),
    ]));
    const badFormat = validateSchema(ref, { ...payload, executor_id: 'not-a-uuid' });
    expect(badFormat.valid).toBe(false);
    expect(JSON.parse(badFormat.errors)).toEqual(expect.arrayContaining([
      expect.objectContaining({ keyword: 'format', params: { format: 'uuid' } }),
    ]));
  });
});
