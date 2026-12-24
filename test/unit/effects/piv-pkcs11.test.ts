// Full fake PKCS#11 calls prove one-shot application controls, including failures during cleanup.
import { expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { childTempEnv } from '../../helpers/child-temp-env.mjs';
function run(mode: string) {
  const result = spawnSync('/usr/bin/python3', ['-B', 'test/fixtures/effects/pkcs11-shim.py',
    resolve('tools/security/piv/piv-pkcs11.py'), mode], { env: childTempEnv(), encoding: 'utf8', timeout: 3000 });
  expect(result.status, result.stderr).toBe(0); expect(result.stderr).toBe('');
  return JSON.parse(result.stdout) as { trace: string[]; error: string | null; logins: number[]; verifies: number; zeroed: boolean; prompts: number; replacementPreserved: boolean };
}
it('uses one initialized read-only session, pure EdDSA and USER then context login/sign from one buffer', () => {
  for (let operation = 0; operation < 2; operation++) {
    const { trace, error } = run('good'); expect(error).toBeNull();
    for (const call of ['C_Initialize', 'C_OpenSession', 'C_SignInit', 'C_Sign', 'C_Logout', 'C_CloseSession', 'C_Finalize']) {
      expect(trace.filter(name => name === call), call).toHaveLength(1);
    }
    // The private object is visible only after USER login (ykcs11 2.7.2), so it is found and its
    // CKA_ALWAYS_AUTHENTICATE read between the USER login and C_SignInit.
    expect(trace.slice(-12)).toEqual(['C_Login', 'C_FindObjectsInit', 'C_FindObjects', 'C_FindObjectsFinal', 'C_GetAttributeValue', 'C_GetAttributeValue',
      'C_SignInit', 'C_Login', 'C_Sign', 'C_Logout', 'C_CloseSession', 'C_Finalize']);
    expect(run('good')).toMatchObject({ logins: [1, 2], verifies: 2, zeroed: true });
  }
});
it.each([['incorrect', 'PIN_INVALID'], ['invalid', 'PIN_INVALID'], ['locked', 'PIN_LOCKED'], ['removed', 'DEVICE_MISSING']])(
  'maps %s from CKR with no login retry, reconnect or second sign', (mode, code) => {
    const { trace, error } = run(mode); expect(error).toBe(code);
    expect(trace.filter(name => name === 'C_Login')).toHaveLength(mode === 'removed' ? 2 : 1);
    expect(trace.filter(name => name === 'C_OpenSession')).toHaveLength(1);
    expect(trace.filter(name => name === 'C_Sign')).toHaveLength(mode === 'removed' ? 1 : 0);
    expect(trace.slice(-3)).toEqual(['C_Logout', 'C_CloseSession', 'C_Finalize']);
  });
it('maps the token touch timeout during C_Sign to TIMEOUT with no retry or second sign', () => {
  // ykcs11 2.7.2 returns CKR_USER_NOT_LOGGED_IN from C_Sign when the YubiKey's own touch wait expires.
  const { trace, error, logins, zeroed } = run('touch-timeout'); expect(error).toBe('TIMEOUT');
  expect(logins).toEqual([1, 2]); expect(zeroed).toBe(true);
  expect(trace.filter(name => name === 'C_Sign')).toHaveLength(1);
  expect(trace.slice(-3)).toEqual(['C_Logout', 'C_CloseSession', 'C_Finalize']);
});
it('compares the registered SPKI before SignInit, C_Login or PIN entry', () => {
  const { trace, error } = run('mismatch'); expect(error).toBe('KEY_MISMATCH');
  expect(trace).not.toContain('C_Login'); expect(trace).not.toContain('C_SignInit');
  expect(trace.slice(-3)).toEqual(['C_Logout', 'C_CloseSession', 'C_Finalize']);
});
it('refuses signing from an unbound public capability probe before C_Login', () => {
  const { trace, error } = run('unbound'); expect(error).toBe('KEY_MISMATCH'); expect(trace).not.toContain('C_Login');
  expect(trace.slice(-3)).toEqual(['C_Logout', 'C_CloseSession', 'C_Finalize']);
});
it('describes without login and finalizes on disposal', () => {
  const { trace, error } = run('describe'); expect(error).toBeNull(); expect(trace).not.toContain('C_Login');
  expect(trace.slice(-3)).toEqual(['C_Logout', 'C_CloseSession', 'C_Finalize']);
});
it.each(['open-error', 'sign-init-error', 'logout-error', 'close-error', 'finalize-error'])('finalizes even on %s with no reconnect', mode => {
  const { trace, error } = run(mode); expect(error).toBe('UNAVAILABLE');
  expect(trace.filter(name => name === 'C_OpenSession')).toHaveLength(1);
  expect(trace.filter(name => name === 'C_Finalize')).toHaveLength(1);
  expect(trace.at(-1)).toBe('C_Finalize');
});

it.each(['pin-once', 'touch-cached'])('refuses %s metadata before SignInit or login', mode => {
  const { trace, error } = run(mode); expect(error).toBe('DENIED');
  expect(trace).not.toContain('C_Login'); expect(trace).not.toContain('C_SignInit');
});
it('refuses a private key without CKA_ALWAYS_AUTHENTICATE after USER login, before SignInit or context login', () => {
  // ykcs11 hides the private object until USER login, so this defense-in-depth check cannot run earlier.
  // PIN-policy metadata (above) still refuses a non-ALWAYS key before any login.
  const { trace, error, logins } = run('not-always-auth'); expect(error).toBe('DENIED');
  expect(logins).toEqual([1]); expect(trace).not.toContain('C_SignInit'); expect(trace).not.toContain('C_Sign');
});
it('cannot find the private key while the session is PUBLIC', () => {
  const { trace, error } = run('public-sign-init'); expect(error).toBe('KEY_MISMATCH');
  expect(trace).not.toContain('C_SignInit'); expect(trace).not.toContain('C_Login');
});

it('rechecks terminal ownership immediately before C_Login', () => {
  const { trace, error } = run('before-login-cancel'); expect(error).toBe('CANCELLED'); expect(trace).not.toContain('C_Login');
});

it.each(['incorrect', 'invalid', 'locked'])('stops after exactly one USER VERIFY on %s and zeros the PIN', mode => {
  const result = run(mode);
  expect(result.logins).toEqual([1]); expect(result.verifies).toBe(1); expect(result.zeroed).toBe(true);
  expect(result.trace).not.toContain('C_SignInit'); expect(result.trace).not.toContain('C_Sign');
});
it.each(['good', 'incorrect', 'locked', 'removed', 'sign-init-error', 'context-incorrect', 'before-login-cancel', 'logout-error', 'close-error', 'finalize-error'])(
  'always attempts Logout, CloseSession and Finalize and zeros the PIN on %s', mode => {
    const result = run(mode);
    expect(result.trace.slice(-3)).toEqual(['C_Logout', 'C_CloseSession', 'C_Finalize']);
    expect(result.zeroed).toBe(true);
  });
it.each(['context-only', 'user-twice'])('vendor state rejects %s', mode => {
  const result = run(mode); expect(result.error).toBe('UNAVAILABLE');
  expect(result.verifies).toBe(mode === 'user-twice' ? 1 : 0);
  expect(result.trace).not.toContain('C_Sign');
});
it('vendor allows repeated context logins for an active operation', () => {
  expect(run('repeated-context')).toMatchObject({ error: null, logins: [1, 2, 2], verifies: 3 });
});

it.each(['lease-before-pin', 'lease-before-login', 'lease-incarnation'])(
  'deterministic %s takeover cancels with zero C_Login calls', mode => {
    const result = run(mode); expect(result.error).toBe('CANCELLED');
    expect(result.trace).not.toContain('C_Login'); expect(result.trace).not.toContain('C_Sign');
    expect(result.prompts).toBe(mode === 'lease-before-pin' || mode === 'lease-incarnation' ? 0 : 1);
    expect(result.replacementPreserved).toBe(mode !== 'lease-incarnation');
  });
it('rechecks the lease immediately before C_Sign after context authentication', () => {
  const result = run('lease-before-sign'); expect(result.error).toBe('CANCELLED');
  expect(result.logins).toEqual([1, 2]); expect(result.trace).not.toContain('C_Sign');
  expect(result.trace.slice(-3)).toEqual(['C_Logout', 'C_CloseSession', 'C_Finalize']);
  expect(result.zeroed).toBe(true); expect(result.replacementPreserved).toBe(true);
});
it('context PIN failure stops without a second context VERIFY', () => {
  const result = run('context-incorrect');
  expect(result).toMatchObject({ error: 'PIN_INVALID', logins: [1, 2], verifies: 2, zeroed: true });
  expect(result.trace).not.toContain('C_Sign');
});

it.each(['incorrect-logout-error', 'incorrect-close-error', 'incorrect-finalize-error'])(
  'preserves the USER PIN failure through %s while attempting every cleanup', mode => {
    const result = run(mode);
    expect(result).toMatchObject({ error: 'PIN_INVALID', logins: [1], verifies: 1, zeroed: true });
    expect(result.trace.slice(-3)).toEqual(['C_Logout', 'C_CloseSession', 'C_Finalize']);
  });

it('compares the registered SPKI during public discovery without sign dispatch', () => {
  const result = run('mismatch-describe'); expect(result.error).toBe('KEY_MISMATCH');
  expect(result.trace).not.toContain('C_Login'); expect(result.trace).not.toContain('C_SignInit');
  expect(result.trace.slice(-3)).toEqual(['C_Logout', 'C_CloseSession', 'C_Finalize']);
});
