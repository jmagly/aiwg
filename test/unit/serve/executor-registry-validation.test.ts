// Source-mode schema checks; built-layout regressions live in executor-v1/client.test.mjs.
import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  validateRegisterPayload, validateDispatchPayload, validateEventEnvelope,
  type ExecutorRegisterRequest, type EventEnvelope,
} from '../../../src/serve/executor-registry.js';

const VALID_EXECUTOR_ID = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
const VALID_REGISTER_REQUEST: ExecutorRegisterRequest = {
  executor_id: VALID_EXECUTOR_ID,
  name: 'test-executor',
  version: '0.3.0',
  spec_version: '1.0.0',
  transport_endpoints: {
    rest: 'http://127.0.0.1:8122',
    ws: 'ws://127.0.0.1:8121',
  },
  capabilities: ['isolation:vm', 'runtime:claude-code', 'platform:linux/x64', 'resumable', 'hitl'],
};

const VALID_DISPATCH_PAYLOAD = {
  mission_id: 'm-abc123',
  objective: 'Add JWT validation to /auth/login and verify the endpoint returns 401 on an expired token.',
  completion: "npm test exits 0; curl -H 'Authorization: Bearer expired-token' /auth/login returns 401",
  long_running: false,
  executor_filter: {
    executor_id: null,
    capabilities: ['runtime:claude-code'],
  },
  metadata: { issue: 1171 },
};

const VALID_EVENT_ENVELOPE: EventEnvelope = {
  event: 'mission.assigned',
  executor_id: VALID_EXECUTOR_ID,
  mission_id: 'm-abc123',
  ts: '2026-05-08T19:30:05.000Z',
  data: { state: 'assigned' },
};

// ── Schema validators ────────────────────────────────────────────────────────

describe('validateRegisterPayload', () => {
  it('accepts a valid register payload', () => {
    const { valid } = validateRegisterPayload(VALID_REGISTER_REQUEST);
    expect(valid).toBe(true);
  });

  it('accepts optional a2a_instance_id on register payloads', () => {
    const { valid } = validateRegisterPayload({
      ...VALID_REGISTER_REQUEST,
      a2a_instance_id: 'sandbox-inst-1',
    });
    expect(valid).toBe(true);
  });

  it('rejects a payload missing required fields', () => {
    const { valid } = validateRegisterPayload({ name: 'test' });
    expect(valid).toBe(false);
  });
});

describe('validateDispatchPayload', () => {
  it('accepts a valid dispatch payload', () => {
    const { valid } = validateDispatchPayload(VALID_DISPATCH_PAYLOAD);
    expect(valid).toBe(true);
  });

  it('accepts a routable A2A instance id override', () => {
    const { valid } = validateDispatchPayload({
      ...VALID_DISPATCH_PAYLOAD,
      a2a_instance_id: 'sandbox-inst-1',
      executor_filter: {
        ...VALID_DISPATCH_PAYLOAD.executor_filter,
        instance_id: 'sandbox-inst-1',
      },
    });
    expect(valid).toBe(true);
  });
});

describe('validateEventEnvelope', () => {
  it('accepts a valid event envelope', () => {
    const { valid } = validateEventEnvelope(VALID_EVENT_ENVELOPE);
    expect(valid).toBe(true);
  });
});

it.each([
  ['registration', validateRegisterPayload, { ...VALID_REGISTER_REQUEST, executor_id: 'bad-uuid' }],
  ['event', validateEventEnvelope, { ...VALID_EVENT_ENVELOPE, ts: 'bad-date' }],
  ['dispatch', validateDispatchPayload, { ...VALID_DISPATCH_PAYLOAD, objective: 42 }],
] as const)('rejects empty and malformed %s payloads in source mode', (_name, validate, malformed) => {
  for (const payload of [{}, malformed]) {
    const result = validate(payload);
    expect(result.valid).toBe(false);
    expect(JSON.parse(result.errors).length).toBeGreaterThan(0);
  }
});

describe('validator initialization failures', () => {
  afterEach(() => {
    vi.doUnmock('module');
    vi.doUnmock('fs');
    vi.doUnmock('../../../src/cli/find-package-root.js');
    vi.resetModules();
  });

  it.each(['ajv/dist/2020.js', 'ajv-formats', 'missing-schema', 'invalid-json', 'late-compile', 'package-root', 'non-error'])(
    'rejects every payload type when setup fails: %s', async failure => {
      vi.resetModules();
      vi.doMock('module', async importOriginal => {
        const actual = await importOriginal<typeof import('module')>();
        return { ...actual, createRequire: (url: string) => {
          const require = actual.createRequire(url);
          return (id: string) => {
            if (id === failure) throw new Error(`fixture ${failure} unavailable`);
            if (failure === 'non-error' && id === 'ajv/dist/2020.js') throw 'fixture non-Error failure';
            return require(id);
          };
        } };
      });
      vi.doMock('fs', async importOriginal => {
        const actual = await importOriginal<typeof import('fs')>();
        return { ...actual, readFileSync: (path: string, ...args: unknown[]) => {
          if (String(path).endsWith('/schemas/executor-v1.json')) {
            if (failure === 'missing-schema') throw new Error('fixture schema unavailable');
            if (failure === 'invalid-json') return '{';
            if (failure === 'late-compile') {
              const schema = JSON.parse(actual.readFileSync(path, 'utf8'));
              delete schema.$defs.dispatch_payload;
              return JSON.stringify(schema);
            }
          }
          return Reflect.apply(actual.readFileSync, actual, [path, ...args]);
        } };
      });
      if (failure === 'package-root') {
        vi.doMock('../../../src/cli/find-package-root.js', () => ({ findPackageRoot: () => null }));
      }
      const mod = await import('../../../src/serve/executor-registry.js');
      const cases = [
        [mod.validateRegisterPayload, VALID_REGISTER_REQUEST],
        [mod.validateEventEnvelope, VALID_EVENT_ENVELOPE],
        [mod.validateDispatchPayload, VALID_DISPATCH_PAYLOAD],
      ] as const;
      for (const [validate, payload] of cases) {
        for (const input of [{}, payload, {}]) {
          expect(validate(input)).toEqual({ valid: false,
            errors: expect.stringMatching(/^Executor schema validation unavailable: .+/) });
        }
      }
    },
  );
});

