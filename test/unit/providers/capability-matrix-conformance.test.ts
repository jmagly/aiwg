import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { load as loadYaml } from 'js-yaml';
import {
  capabilityRows, formatCapabilityTable, formatFeatureSupport, getDaemonTier,
  getEmulationStrategy, getProviderCapabilities, loadCapabilityMatrix, resolveCapabilitySurface,
  type CapabilityMatrix, type ProviderCapabilities,
} from '../../../src/providers/capability-matrix.js';
import { DESKTOP_FEATURE_KEYS, normalizeCapabilityDefaults } from '../../../src/providers/capability-surfaces.js';
import { getProviderDefinition } from '../../../src/providers/provider-definitions.js';

const baseline = JSON.parse(readFileSync('test/fixtures/providers/capability-matrix/base-2629.json', 'utf8'));
const matrix = loadCapabilityMatrix();

describe('per-surface capability matrix conformance (#2629)', () => {
  it('preserves every pre-existing base field and defaults all seven new keys to unsupported', () => {
    expect(Object.keys(matrix.providers)).toEqual(Object.keys(baseline));
    for (const [id, caps] of Object.entries(matrix.providers)) {
      const copy = structuredClone(caps);
      delete copy.surfaces;
      delete copy.scheduling;
      for (const key of DESKTOP_FEATURE_KEYS) {
        expect(copy.native_features[key], `${id}/${key}`).toBe(false);
        expect(copy.emulation[key], `${id}/${key}`).toBeNull();
        delete (copy.native_features as Record<string, unknown>)[key];
        delete (copy.emulation as Record<string, unknown>)[key];
        expect(matrix.features[key]).toMatchObject({ emulation_strategies: {} });
      }
      expect(copy, id).toEqual(baseline[id]);
    }
  });

  it('declares defaults in YAML for direct consumers and normalizes omitted keys for older matrices', () => {
    const raw = loadYaml(readFileSync('agentic/code/providers/capability-matrix.yaml', 'utf8')) as CapabilityMatrix;
    for (const caps of Object.values(raw.providers)) {
      for (const key of DESKTOP_FEATURE_KEYS) expect(caps.native_features[key]).toBe(false);
    }
    const old = normalizeCapabilityDefaults({ ...matrix, providers: structuredClone(baseline) });
    expect(old.providers.codex.native_features.browser_preview).toBe(false);
    expect(old.providers.codex.emulation.browser_preview).toBeNull();
  });

  it('resolves provider aliases and exact/runtime surface names without changing provider identity', () => {
    const desktop = getProviderCapabilities('claude', 'desktop')!;
    expect(desktop).toEqual(getProviderCapabilities('claude-code', 'claude-desktop'));
    expect(getProviderCapabilities('claude-desktop')).toEqual(desktop);
    expect(desktop.display_name).toBe('Claude Desktop');
    expect(desktop.native_features.mcp).toBe(true);
    expect(desktop.interaction).toMatchObject({ tool: 'AskUserQuestion', structured_questions: 'native' });
    expect(getProviderDefinition('claude')!.id).toBe('claude');
    expect(matrix.providers).not.toHaveProperty('claude-desktop');
    for (const surface of [null, 'cli', 'web', 'cloud', 'ssh', 'wsl', 'unknown']) {
      expect(getProviderCapabilities('claude', surface)).toBe(matrix.providers['claude-code']);
    }
    expect(getProviderCapabilities('unknown', 'desktop')).toBeUndefined();
  });

  it('merges nested values, replaces arrays/null/false, and never mutates base or overlays', () => {
    const base = structuredClone(matrix.providers['claude-code']);
    base.surfaces = { test: { runtime_surface: 'desktop', native_features: { mcp: false },
      emulation: { cron: null }, interaction: { notes: 'override', paths: {
        fixture: { status: 'unverified', sources: [] },
      } }, scheduling: { session_loop: { sources: ['replacement'] } } } };
    const before = structuredClone(base);
    const resolved = resolveCapabilitySurface(base, 'test');
    expect(resolved.native_features.mcp).toBe(false);
    expect(resolved.native_features.tasks).toBe(true);
    expect(resolved.emulation.cron).toBeNull();
    expect(resolved.interaction?.tool).toBe('AskUserQuestion');
    expect(resolved.scheduling?.session_loop.sources).toEqual(['replacement']);
    resolved.scheduling!.session_loop.sources.push('mutation');
    expect(base).toEqual(before);
    base.surfaces.second = { runtime_surface: 'desktop', display_name: 'second' };
    expect(resolveCapabilitySurface(base, 'desktop')).toBe(base);
    expect(resolveCapabilitySurface(base, 'test').native_features.mcp).toBe(false);
  });

  it('renders old provider cells unchanged and adds ordered surface rows and feature columns', () => {
    const table = formatCapabilityTable();
    const rows = Object.entries(capabilityRows(matrix));
    expect(rows.slice(0, 3).map(([id]) => id)).toEqual([
      'claude-code', 'claude-code/claude-desktop', 'codex',
    ]);
    for (const caps of Object.values(baseline) as ProviderCapabilities[]) {
      const line = table.split('\n').find(row => row.startsWith(caps.display_name.padEnd(18) + '| '))!;
      const cells = line.split('| ').slice(1, 8).map(cell => cell.trim());
      expect(cells).toEqual(Object.keys(baseline['claude-code'].native_features).map(key => {
        const feature = key as keyof typeof caps.native_features;
        const emu = caps.emulation[feature];
        return caps.native_features[feature] ? 'NATIVE' : emu === 'external-trigger' ? 'EXTERNAL' : emu ?? '--';
      }));
    }
    expect(table).toContain('Claude Desktop');
    for (const key of DESKTOP_FEATURE_KEYS) {
      expect(table).toContain(key);
      expect(formatFeatureSupport(key)).toMatch(/Claude Desktop\s+NATIVE/);
      const evidence = getProviderCapabilities('claude', 'desktop')!.feature_evidence![key]!;
      expect(evidence.status).toBe('supported');
      expect(evidence.sources.length).toBeGreaterThan(0);
      for (const source of evidence.sources) {
        if (source.startsWith('https:')) {
          expect(readFileSync('docs/planning/claude-desktop-provider/assessment-and-issue-plan.md', 'utf8')).toContain(source);
        } else expect(existsSync(source.split('#')[0])).toBe(true);
      }
      expect(getEmulationStrategy(getProviderCapabilities('claude', 'desktop')!, key)).toBe('native');
    }
  });

  it('models the three scheduling lifetimes and keeps the proposed daemon tier surface-only', () => {
    const desktop = getProviderCapabilities('claude', 'desktop')!;
    expect(desktop.scheduling?.session_loop).toMatchObject({ lifetime: 'session', survives_machine_off: false });
    expect(desktop.scheduling?.desktop_local).toMatchObject({ minimum_interval_minutes: 1,
      requires_app_open: true, requires_machine_awake: true, missed_runs: 'one-catch-up' });
    expect(desktop.scheduling?.cloud_routine).toMatchObject({ minimum_interval_minutes: 60,
      survives_machine_off: true, triggers: ['schedule', 'api', 'github-event'] });
    expect(getDaemonTier('claude', 'desktop')).toBe('scheduled');
    expect(getDaemonTier('claude')).toBe('unsupported');
    expect(desktop.native_features.daemon).toBe(false);
    expect(desktop.interaction?.paths).toMatchObject({
      report_findings: { status: 'unverified', tool: 'ReportFindings' },
      widget_elicitation: { status: 'unverified' }, artifact_elicitation: { status: 'unverified' },
    });
  });
});
