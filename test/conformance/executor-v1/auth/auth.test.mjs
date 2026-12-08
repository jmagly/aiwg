/**
 * Conformance — Auth Category (Core)
 *
 * Assertions:
 *  - Token enforcement: authenticate() returns false for missing/wrong token
 *  - Loopback default: first register from loopback is the happy path
 *  - Authenticated re-registration preserves the issued token
 *  - Missing/wrong credentials cannot reclaim an existing identity
 *
 * Historical token-rotation fixture assertions remain hash-pinned below.
 * Runtime registry checks use the current authenticated reclaim contract;
 * the caller's source address never substitutes for its bearer credential.
 *
 * @level Core
 * @issue #1183
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  loadFixture,
  hashFixture,
  reviewedFixtureHashes,
  validateSchema,
  stripAnnotations,
  createRegistryForTest,
} from '../client.mjs';

// ── Fixture integrity ────────────────────────────────────────────────────────

const FIXTURE_HASH = reviewedFixtureHashes['auth-token-rotation'];

describe('[Core] Auth — fixture integrity', () => {
  it('auth-token-rotation fixture hash is stable (drift guard)', () => {
    expect(hashFixture('auth-token-rotation')).toBe(FIXTURE_HASH);
  });
});

// ── Token enforcement ────────────────────────────────────────────────────────

describe('[Core] Auth — token enforcement', () => {
  let registry;
  let issuedToken;
  const executorId = 'c3d4e5f6-a7b8-9012-cdef-345678901234';

  beforeAll(async () => {
    ({ registry } = await createRegistryForTest());

    const fixture = loadFixture('auth-token-rotation');
    // Register from phase_1 (loopback)
    const result = registry.register(fixture.phase_1_initial_loopback_register.request.body, issuedToken);
    expect(result).not.toHaveProperty('error');
    issuedToken = result.token;
  });

  afterAll(() => { try { registry.shutdown(); } catch { /* ignore */ } });

  it('authenticate returns true for correct token', () => {
    const fixture = loadFixture('auth-token-rotation');
    const { token } = registry.register(fixture.phase_1_initial_loopback_register.request.body, issuedToken);
    expect(token).toBe(issuedToken);
    expect(registry.authenticate(executorId, token)).toBe(true);
  });

  it('authenticate returns false for wrong token', () => {
    expect(registry.authenticate(executorId, 'completely-wrong-token-abc123')).toBe(false);
  });

  it('authenticate returns false for empty token', () => {
    expect(registry.authenticate(executorId, '')).toBe(false);
  });

  it('authenticate returns false for unknown executor_id', () => {
    expect(registry.authenticate('00000000-0000-0000-0000-000000000000', 'any-token')).toBe(false);
  });

  it.each([undefined, '', 'completely-wrong-token-abc123'])('rejects identity reclaim with credential %s without changing registration', credential => {
    const body = loadFixture('auth-token-rotation').phase_1_initial_loopback_register.request.body;
    const before = structuredClone(registry.get(executorId));
    const result = registry.register({ ...body, name: 'unauthorized-replacement' }, credential);
    expect(result).toEqual({ error: 'Unauthorized', status: 401 });
    expect(registry.get(executorId)).toEqual(before);
    expect(registry.authenticate(executorId, issuedToken)).toBe(true);
    expect(registry.register(body, issuedToken).token).toBe(issuedToken);
  });
});

// ── Loopback registration ─────────────────────────────────────────────────────

describe('[Core] Auth — loopback registration (happy path)', () => {
  const fixture = loadFixture('auth-token-rotation');
  let registry;
  let issuedToken;

  beforeAll(async () => {
    ({ registry } = await createRegistryForTest());
    const result = registry.register(fixture.phase_1_initial_loopback_register.request.body, issuedToken);
    issuedToken = result.token;
  });

  afterAll(() => { try { registry.shutdown(); } catch { /* ignore */ } });

  it('loopback registration returns 201-shape (no error)', () => {
    const result = registry.register(fixture.phase_1_initial_loopback_register.request.body, issuedToken);
    expect(result).not.toHaveProperty('error');
    expect(result).toHaveProperty('executor_id');
    expect(result).toHaveProperty('token');
    expect(result).toHaveProperty('registered_at');
  });

  it('register_response validates against schema', () => {
    const result = registry.register(fixture.phase_1_initial_loopback_register.request.body, issuedToken);
    const { valid, errors } = validateSchema(
      'executor.aiwg.io/v1#/$defs/register_response',
      result
    );
    expect(valid, `Schema errors: ${errors}`).toBe(true);
  });

  it('issued token is non-empty string', () => {
    expect(typeof issuedToken).toBe('string');
    expect(issuedToken.length).toBeGreaterThan(0);
  });
});

// ── Token persistence (re-register reclaims same identity) ───────────────────

describe('[Core] Auth — token persistence on re-register', () => {
  const fixture = loadFixture('auth-token-rotation');
  let registry;

  afterAll(() => { try { registry?.shutdown(); } catch { /* ignore */ } });

  it('re-register with same executor_id returns same token (identity persistence)', async () => {
    ({ registry } = await createRegistryForTest());
    const body = fixture.phase_1_initial_loopback_register.request.body;

    const first  = registry.register(body);
    const second = registry.register(body, first.token);

    expect(second.token).toBe(first.token);
    expect(first).not.toHaveProperty('error');
    expect(second).not.toHaveProperty('error');
  });

  it('re-register with different source does not change token (registry invariant)', async () => {
    // A different source must still authenticate to reclaim the prior token.
    ({ registry } = await createRegistryForTest());

    const loopbackBody = fixture.phase_1_initial_loopback_register.request.body;
    const nonLoopbackBody = fixture.phase_2_non_loopback_register.request.body;

    const first  = registry.register(loopbackBody);
    const second = registry.register(nonLoopbackBody, first.token);

    expect(first).not.toHaveProperty('error');
    expect(second).not.toHaveProperty('error');
    // Authenticated registration preserves identity regardless of source.
    expect(second.token).toBe(first.token);
  });
});

// ── Token rotation fixture assertions ────────────────────────────────────────

describe('[Core] Auth — token rotation fixture assertions (spec compliance check)', () => {
  const fixture = loadFixture('auth-token-rotation');

  it('phase_1 and phase_2 registered_at differ (rotation occurred at different time)', () => {
    const t1 = new Date(fixture.phase_1_initial_loopback_register.response.body.registered_at);
    const t2 = new Date(fixture.phase_2_non_loopback_register.response.body.registered_at);
    expect(t2.getTime()).toBeGreaterThanOrEqual(t1.getTime());
  });

  it('fixture asserts old token is rejected (phase_3 expects 401)', () => {
    // Verify the fixture itself documents the expected behavior correctly
    expect(fixture.phase_3_old_token_rejected.response.status).toBe(401);
    expect(fixture.phase_3_old_token_rejected.response.body.error).toBe('token_invalid');
  });

  it('fixture asserts new token is accepted (phase_4 expects 200)', () => {
    expect(fixture.phase_4_new_token_accepted.response.status).toBe(200);
  });

  it('fixture assertions array documents the token rotation requirement', () => {
    expect(fixture.assertions).toContain(
      'phase_1 response.body.token != phase_2 response.body.token (rotation occurred)'
    );
    expect(fixture.assertions).toContain('phase_3 response.status == 401 (old token rejected)');
    expect(fixture.assertions).toContain('phase_4 response.status == 200 (new token accepted)');
  });

  it('phase_2 response body validates against register_response schema', () => {
    const { valid, errors } = validateSchema(
      'executor.aiwg.io/v1#/$defs/register_response',
      stripAnnotations(fixture.phase_2_non_loopback_register.response.body)
    );
    expect(valid, `Schema errors: ${errors}`).toBe(true);
  });

  it('phase_4 response body executors list validates against executors_list_response schema', () => {
    const { valid, errors } = validateSchema(
      'executor.aiwg.io/v1#/$defs/executors_list_response',
      stripAnnotations(fixture.phase_4_new_token_accepted.response.body)
    );
    expect(valid, `Schema errors: ${errors}`).toBe(true);
  });
});
