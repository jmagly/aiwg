import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  auditLegacyPermissions,
  evaluateAuthorization,
  exportProviderMappings,
  isDefaultDeliveryPolicy,
  normalizeLegacyPermissions,
  normalizeProjectPermissions,
  validateAuthorization,
  type AuthorizationConfig,
} from '../../../src/policy/authorization.js';
import { emptyConfig } from '../../../src/config/aiwg-config.js';

function model(): AuthorizationConfig {
  return {
    version: '1',
    default_effect: 'deny',
    resources: {
      'repo:aiwg': { type: 'repo', value: 'roctinam/aiwg' },
      'repo:other': { type: 'repo', value: 'roctinam/other' },
    },
    permissions: {
      read: { actions: ['read'], resource_types: ['repo'] },
      write: { actions: ['write'], resource_types: ['repo'] },
      'deny-write': { actions: ['write'], resource_types: ['repo'], effect: 'deny' },
    },
    roles: {
      reader: { permissions: ['read'] },
      writer: { permissions: ['write'], inherits: ['reader'], boundaries: ['aiwg-only'] },
      blocked: { permissions: ['deny-write'] },
    },
    boundaries: { 'aiwg-only': { permissions: ['read', 'write'], resources: ['repo:aiwg'] } },
    assignments: [{
      id: 'agent',
      subjects: [{ kind: 'workload', id: 'aiwg:agent' }],
      roles: ['writer', 'blocked'],
      scope: { resources: ['repo:*'] },
    }],
  };
}

describe('normalized authorization evaluator', () => {
  it('defaults to deny for unknown subjects, actions, and resources', () => {
    expect(evaluateAuthorization(model(), {
      subjects: [{ kind: 'workload', id: 'unknown' }], action: 'read', resource: 'repo:aiwg',
    }).allowed).toBe(false);
    expect(evaluateAuthorization(model(), {
      subjects: [{ kind: 'workload', id: 'aiwg:agent' }], action: 'read', resource: 'repo:unknown',
    })).toEqual({ allowed: false, reason: 'unknown-resource', matched_permissions: [] });
    expect(evaluateAuthorization(model(), {
      subjects: [{ kind: 'workload', id: 'aiwg:agent' }], action: 'unknown', resource: 'repo:aiwg',
    }).allowed).toBe(false);
  });

  it('supports inherited permissions and boundary intersection', () => {
    expect(evaluateAuthorization(model(), {
      subjects: [{ kind: 'workload', id: 'aiwg:agent' }], action: 'read', resource: 'repo:aiwg',
    }).allowed).toBe(true);
    expect(evaluateAuthorization(model(), {
      subjects: [{ kind: 'workload', id: 'aiwg:agent' }], action: 'read', resource: 'repo:other',
    }).allowed).toBe(false);
  });

  it('gives explicit deny precedence over allow', () => {
    const decision = evaluateAuthorization(model(), {
      subjects: [{ kind: 'workload', id: 'aiwg:agent' }], action: 'write', resource: 'repo:aiwg',
    });
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toBe('explicit-deny:deny-write');
  });

  it('fails closed for unmet conditions and expired assignments', () => {
    const value = model();
    value.assignments[0]!.conditions = { tenant: 'one' };
    expect(evaluateAuthorization(value, {
      subjects: [{ kind: 'workload', id: 'aiwg:agent' }], action: 'read', resource: 'repo:aiwg',
    }).allowed).toBe(false);
    value.assignments[0]!.conditions = undefined;
    value.assignments[0]!.expires_at = '2020-01-01T00:00:00Z';
    expect(evaluateAuthorization(value, {
      subjects: [{ kind: 'workload', id: 'aiwg:agent' }], action: 'read', resource: 'repo:aiwg',
      now: new Date('2026-01-01T00:00:00Z'),
    }).allowed).toBe(false);
  });

  it.each(['invalid-date', '', '2026-99-99T00:00:00Z', 'Infinity'])('fails closed for malformed assignment expiry %j', expires_at => {
    const value = model(); value.assignments[0]!.expires_at = expires_at;
    expect(validateAuthorization(value).map(d => d.code)).toContain('invalid-expiry');
    expect(evaluateAuthorization(value, {
      subjects: [{ kind: 'workload', id: 'aiwg:agent' }], action: 'read', resource: 'repo:aiwg',
      now: new Date('2026-12-06T00:00:00Z'),
    })).toEqual({ allowed: false, reason: 'default-deny', matched_permissions: [] });
  });

  it.each([undefined, '2026-12-06T00:00:00.001Z', '2026-12-06T00:00:00Z'])('preserves the assignment expiry boundary %j', expires_at => {
    const value = model(); value.assignments[0]!.expires_at = expires_at;
    expect(evaluateAuthorization(value, {
      subjects: [{ kind: 'workload', id: 'aiwg:agent' }], action: 'read', resource: 'repo:aiwg',
      now: new Date('2026-12-06T00:00:00Z'),
    }).allowed).toBe(expires_at !== '2026-12-06T00:00:00Z');
  });

  it('requires bounded OpenBao mappings using environment locators', () => {
    const invalid = model();
    invalid.provider_mappings = { openbao: [{ stable_id: 'commit-signer' }] };
    expect(validateAuthorization(invalid).map(d => d.code)).toEqual(
      expect.arrayContaining(['openbao-locator', 'openbao-constraints']),
    );
  });

  it('preserves provider-native identity fields and reports lossy concepts', () => {
    const value = model();
    value.provider_mappings = {
      aws_iam: [{ stable_id: 'writer', provider_id: 'arn:example', principal: 'svc', scope: '/project', actions: ['write'], resources: ['repo:aiwg'], conditions: { tenant: 'one' } }],
    };
    const exported = exportProviderMappings(value, 'aws_iam');
    expect(exported.mappings).toEqual(value.provider_mappings.aws_iam);
    expect(exported.diagnostics.map(d => d.code)).toContain('aws-role-inheritance-loss');
  });
});

describe('legacy normalization', () => {
  it('is deterministic, idempotent, and does not expand repos[].allowed', () => {
    const legacy = {
      version: '1' as const,
      providers: ['codex'],
      installed: {},
      scripts: {},
      repos: [{ name: 'api', path: './api', allowed: ['read', 'commit'] as const }],
    };
    const first = normalizeLegacyPermissions(legacy);
    const second = normalizeLegacyPermissions(first);
    expect(second).toBe(first);
    expect(Object.keys(first.authorization?.permissions ?? {})).toEqual(['repo.read', 'repo.commit']);
    expect(first.authorization?.default_effect).toBe('deny');
  });

  it('does not flag the tool-written delivery default as a legacy permission source (#3635)', async () => {
    expect(isDefaultDeliveryPolicy(emptyConfig().delivery)).toBe(true);
    const { ci_timing: _added, ...earlierDefault } = emptyConfig().delivery!;
    expect(isDefaultDeliveryPolicy(earlierDefault)).toBe(true);
    expect(isDefaultDeliveryPolicy({ ...emptyConfig().delivery, ci_timing: 'after-merge' })).toBe(false);
    const dir = await mkdtemp(join(tmpdir(), 'aiwg-auth-delivery-default-'));
    try {
      const config = { ...emptyConfig(), delivery: emptyConfig().delivery };
      const diagnostics = await auditLegacyPermissions(dir, config);
      expect(diagnostics.map(d => d.code)).not.toContain('legacy-delivery-policy');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('still flags operator-edited delivery as a legacy permission source (#3635)', async () => {
    const edited = { ...emptyConfig().delivery, mode: 'direct' as const };
    expect(isDefaultDeliveryPolicy(edited)).toBe(false);
    const dir = await mkdtemp(join(tmpdir(), 'aiwg-auth-delivery-edited-'));
    try {
      const config = { ...emptyConfig(), delivery: edited };
      const diagnostics = await auditLegacyPermissions(dir, config);
      expect(diagnostics.map(d => d.code)).toContain('legacy-delivery-policy');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('imports historical YAML action fields without retaining a new legacy repos block', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aiwg-auth-migrate-'));
    try {
      await mkdir(join(dir, '.aiwg', 'security'), { recursive: true });
      await writeFile(join(dir, '.aiwg', 'security', 'repo-access.manifest.yaml'), [
        'version: "1"',
        'default_policy: deny',
        'repos:',
        '  - name: api',
        '    path: ./api',
        '    permissions: [read, push]',
      ].join('\n'));
      const legacy = { version: '1' as const, providers: ['codex'], installed: {}, scripts: {} };
      const normalized = await normalizeProjectPermissions(dir, legacy);
      expect(normalized.repos).toBeUndefined();
      expect(Object.keys(normalized.authorization?.permissions ?? {})).toEqual(['repo.read', 'repo.push']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
