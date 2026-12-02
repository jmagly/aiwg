import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getProviderDefinition, PROVIDER_IDS } from '../../../src/providers/provider-definitions.js';

describe('Claude declared surfaces', () => {
  it('registers both documentation sources and links canonical onboarding', () => {
    const root = resolve(import.meta.dirname, '../../..');
    const manifest = JSON.parse(readFileSync(resolve(root, 'docs/_manifest.json'), 'utf8'));
    for (const id of ['providers/claude-desktop', 'architecture/adr-claude-desktop-surface']) {
      expect(manifest.order).toContain(id);
      expect(manifest.sections).toContainEqual(expect.objectContaining({ id, file: `${id}.md` }));
      const page = readFileSync(resolve(root, `docs/${id}.md`), 'utf8');
      expect(page.split('\n').slice(0, 6).join('\n')).toContain(
        '> **First time using AIWG?** Begin with [Install, Connect, and Verify](../getting-started/install-connect-verify.md).',
      );
    }
  });

  it('registers four surfaces under the existing Claude provider', () => {
    const surfaces = getProviderDefinition('claude')!.surfaces.related;
    expect(surfaces.map(({ id, relationship, deployable }) => ({ id, relationship, deployable }))).toEqual([
      { id: 'claude-code-cli', relationship: 'same-provider', deployable: true },
      { id: 'claude-desktop', relationship: 'same-provider', deployable: true },
      { id: 'claude-desktop-chat', relationship: 'companion-standard', deployable: false },
      { id: 'claude-code-web', relationship: 'future-provider', deployable: false },
    ]);
    expect(surfaces[1].aliases).toEqual(['desktop', 'cc-desktop']);
    expect(surfaces[0].paths).toEqual(surfaces[1].paths);
    expect(PROVIDER_IDS).toHaveLength(20);
    for (const { id } of surfaces) expect(PROVIDER_IDS).not.toContain(id);
    expect(getProviderDefinition('claude-desktop-chat')).toBeUndefined();
    expect(getProviderDefinition('claude-code-web')).toBeUndefined();
  });
});
