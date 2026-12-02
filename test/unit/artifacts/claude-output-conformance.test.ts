import { mkdtemp } from '../../helpers/temp-dir.js';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  CLAUDE_ARTIFACT_DESTINATIONS, writeClaudeArtifactOutputs,
  type ArtifactOutputsConfig, type WriteArtifactOutputsOptions,
} from '../../../src/artifacts/output-policy.js';
import { resolveProjectAiwgDirForWrite } from '../../../src/config/project-artifacts.js';

async function fixture(project: ArtifactOutputsConfig = { provider_native: 'explicit-only' }) {
  const work = await mkdtemp(join(tmpdir(), 'claude-output-'));
  const projectDir = join(work, 'project');
  const external = join(work, 'external-artifacts');
  await mkdir(projectDir);
  await mkdir(external);
  await writeFile(join(projectDir, '.aiwg-location'), external + '\n');
  const artifactRoot = resolveProjectAiwgDirForWrite(projectDir, {});
  const canonicalPath = join(artifactRoot, 'reviews', 'review.md');
  const provenance = join(artifactRoot, 'provenance', 'artifact-outputs.jsonl');
  const writeCanonical = vi.fn(async () => {
    await mkdir(dirname(canonicalPath), { recursive: true });
    await writeFile(canonicalPath, '# Canonical review\n');
    return canonicalPath;
  });
  const present = vi.fn(async (destination: string, canonical: string) => {
    // These observations happen inside the export, before it returns a reference.
    expect(canonical).toBe(canonicalPath);
    expect(await readFile(canonical, 'utf8')).toBe('# Canonical review\n');
    return `provider-ref:${destination}/123`;
  });
  const options: Omit<WriteArtifactOutputsOptions, 'supportedDestinations'> = {
    artifactRoot, project, explicitDestinations: ['claude-desktop.artifact'], writeCanonical, present,
  };
  return { options, projectDir, canonicalPath, provenance, present, writeCanonical };
}

describe('Claude canonical-first output conformance (#2634)', () => {
  it.each(CLAUDE_ARTIFACT_DESTINATIONS)('persists canonical before %s and appends complete derived-export provenance', async destination => {
    const f = await fixture();
    const startedAt = Date.now();
    f.options.explicitDestinations = [destination];
    f.present.mockImplementationOnce(async (_id, canonical) => {
      expect(await readFile(canonical, 'utf8')).toBe('# Canonical review\n');
      await expect(access(f.provenance)).rejects.toThrow();
      return `provider-ref:${destination}/first`;
    });
    const first = await writeClaudeArtifactOutputs(f.options);
    expect(first).toMatchObject({ canonicalPath: f.canonicalPath, presentations: [destination], diagnostics: [], provenancePaths: [f.provenance] });
    expect(f.writeCanonical.mock.invocationCallOrder[0]).toBeLessThan(f.present.mock.invocationCallOrder[0]);
    await writeClaudeArtifactOutputs(f.options);
    const rows = (await readFile(f.provenance, 'utf8')).trim().split('\n').map(row => JSON.parse(row));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      schemaVersion: 'aiwg.artifact-output-provenance.v1', canonicalPath: f.canonicalPath,
      presentationDestination: destination, presentationReference: `provider-ref:${destination}/first`,
      authority: 'explicit-task', createdAt: expect.any(String),
    });
    expect(Date.parse(rows[0].createdAt)).toBeGreaterThanOrEqual(startedAt);
    expect(Date.parse(rows[0].createdAt)).toBeLessThanOrEqual(Date.now());
    expect(rows[1].presentationReference).toBe(`provider-ref:${destination}/123`);
    await expect(access(join(f.projectDir, '.aiwg', 'provenance'))).rejects.toThrow();
  });

  it.each<ArtifactOutputsConfig>([
    { provider_native: 'disabled' },
    { destinations: { 'claude-desktop.artifact': { enabled: false } } },
    { destinations: { 'claude-desktop.artifact': { use_when: 'disabled' } } },
  ])('refuses explicit Artifact publishing under project policy %j', async project => {
    const f = await fixture(project);
    const result = await writeClaudeArtifactOutputs(f.options);
    expect(result.presentations).toEqual([]);
    expect(result.diagnostics).toEqual(["Destination 'claude-desktop.artifact' is disabled by project policy."]);
    expect(f.present).not.toHaveBeenCalled();
    expect(await readFile(f.canonicalPath, 'utf8')).toBe('# Canonical review\n');
    await expect(access(f.provenance)).rejects.toThrow();
  });

  it.each(['claude-desktop.future-canvas', 'claude-desktop.doc', 'claude-code.future-design'])('fails safe for %s even when configured and explicitly requested', async destination => {
    const f = await fixture({ provider_native: 'project-default', destinations: { [destination]: { enabled: true, use_when: 'project-default' } } });
    f.options.explicitDestinations = [destination];
    f.options.providerDefaults = [destination];
    const result = await writeClaudeArtifactOutputs(f.options);
    expect(result.presentations).toEqual([]);
    expect(result.diagnostics).toEqual([`Destination '${destination}' is unknown or unsupported and was not selected.`]);
    expect(f.present).not.toHaveBeenCalled();
    await expect(access(f.provenance)).rejects.toThrow();
  });

  it('does not let user or provider defaults opt an explicit-only project in', async () => {
    const f = await fixture();
    f.options.explicitDestinations = [];
    f.options.providerDefaults = ['claude-desktop.artifact'];
    f.options.userPreference = { provider_native: 'project-default', destinations: { 'claude-desktop.artifact': { use_when: 'project-default' } } };
    const result = await writeClaudeArtifactOutputs(f.options);
    expect(result.presentations).toEqual([]);
    expect(result.diagnostics.join()).toContain('requires an explicit per-task request');
    expect(f.present).not.toHaveBeenCalled();
  });

  it('records project-default authority only when the project intentionally permits it', async () => {
    const f = await fixture({ provider_native: 'project-default', destinations: { 'claude-desktop.artifact': { enabled: true, use_when: 'project-default' } } });
    f.options.explicitDestinations = [];
    await writeClaudeArtifactOutputs(f.options);
    expect(JSON.parse((await readFile(f.provenance, 'utf8')).trim()).authority).toBe('project-default');
  });

  it('never starts a presentation when the canonical write fails', async () => {
    const f = await fixture();
    f.writeCanonical.mockRejectedValueOnce(new Error('canonical write failed'));
    await expect(writeClaudeArtifactOutputs(f.options)).rejects.toThrow('canonical write failed');
    expect(f.present).not.toHaveBeenCalled();
    await expect(access(f.provenance)).rejects.toThrow();
  });

  it.each(['failed', 'empty-reference'])('keeps canonical output without a false success record for a %s presentation', async outcome => {
    const f = await fixture();
    if (outcome === 'failed') f.present.mockRejectedValueOnce(new Error('provider unavailable'));
    else f.present.mockResolvedValueOnce(' ');
    await expect(writeClaudeArtifactOutputs(f.options)).rejects.toThrow(outcome === 'failed' ? 'provider unavailable' : 'no presentation reference');
    expect(await readFile(f.canonicalPath, 'utf8')).toBe('# Canonical review\n');
    await expect(access(f.provenance)).rejects.toThrow();
  });
});
