// Offline host-configuration and approval-pin regression coverage.
import { describe, expect, it, vi } from 'vitest';
import { dagLiveApprovalTemplate, dagLiveSecretPathDigest } from '../../../src/decision/graph-live-qualification.js';
import { generateDagLiveWorkload, dagLivePreregistration } from '../../../src/decision/graph-live-workload.js';
// @ts-expect-error untyped digest-pinned resolver
import { createOpenBaoJevResolver, JEV_SECRET_REFERENCE, JevResolverError } from '../../../tools/decision/jev-openbao-credential.mjs';

const env = { BAO_ADDR: 'https://vault.example.com:8200', AIWG_JEV_OPENBAO_SECRET_PATH: 'kv_fixture/data/jev/api-key',
  AIWG_OPENBAO_TOKEN_HELPER: '/opt/fixture/openbao-token.sh' };
const pin = { origin: env.BAO_ADDR, secretPathDigest: dagLiveSecretPathDigest(env.AIWG_JEV_OPENBAO_SECRET_PATH) };
const workload = generateDagLiveWorkload();
const preregistration = dagLivePreregistration(workload);

describe('D12 approval template host configuration', () => {
  it('uses the configured origin and locator without persisting the locator', () => {
    const template = dagLiveApprovalTemplate(workload, preregistration, env);
    expect(template.secretService).toEqual(pin);
    expect(JSON.stringify(template)).not.toContain(env.AIWG_JEV_OPENBAO_SECRET_PATH);
    expect(dagLiveApprovalTemplate(workload, preregistration, { ...env, BAO_ADDR: `${env.BAO_ADDR}/` }).secretService).toEqual(pin);
  });
  it.each(['BAO_ADDR', 'AIWG_JEV_OPENBAO_SECRET_PATH'] as const)('requires %s', key => {
    for (const value of [undefined, '']) {
      expect(() => dagLiveApprovalTemplate(workload, preregistration, { ...env, [key]: value })).toThrow(key);
    }
  });
  it.each([{ BAO_ADDR: 'http://vault.example.com' }, { BAO_ADDR: 'https://vault.example.com/path' },
    { AIWG_JEV_OPENBAO_SECRET_PATH: 'kv_fixture/data/../escape' }])('rejects invalid host settings', override => {
    expect(() => dagLiveApprovalTemplate(workload, preregistration, { ...env, ...override })).toThrow(/D12 configuration/);
  });
});

describe('Jev resolver host configuration fails before acquiring a token', () => {
  it.each(['BAO_ADDR', 'AIWG_JEV_OPENBAO_SECRET_PATH', 'AIWG_OPENBAO_TOKEN_HELPER'] as const)('requires %s', async key => {
    for (const value of [undefined, '']) {
      const acquireToken = vi.fn(); const request = vi.fn();
      const resolver = createOpenBaoJevResolver({ pin, env: { ...env, [key]: value }, acquireToken, request });
      await expect(resolver(JEV_SECRET_REFERENCE)).rejects.toBeInstanceOf(JevResolverError);
      await expect(resolver(JEV_SECRET_REFERENCE)).rejects.toMatchObject({ category: 'configuration' });
      expect(acquireToken).not.toHaveBeenCalled(); expect(request).not.toHaveBeenCalled();
    }
  });
  it.each([{ BAO_ADDR: 'https://other.example.com' }, { AIWG_JEV_OPENBAO_SECRET_PATH: 'kv_fixture/data/other/key' },
    { AIWG_OPENBAO_TOKEN_HELPER: 'relative.sh' }])('refuses a changed pin or invalid helper', async override => {
    const acquireToken = vi.fn(); const request = vi.fn();
    const resolver = createOpenBaoJevResolver({ pin, env: { ...env, ...override }, acquireToken, request });
    await expect(resolver(JEV_SECRET_REFERENCE)).rejects.toMatchObject({ category: 'configuration' });
    expect(acquireToken).not.toHaveBeenCalled(); expect(request).not.toHaveBeenCalled();
  });
});
