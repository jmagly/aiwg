import { readFileSync, readdirSync } from 'node:fs';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';

const root = 'agentic/code/addons/voice-framework/voices/templates';
describe('channel-independent voice presets', () => {
  it('keeps all five legacy presets compatible without requiring signature phrases or rhetorical quizzes', () => {
    const files = readdirSync(root).filter(name => name.endsWith('.yaml'));
    expect(files).toHaveLength(5);
    for (const name of files) {
      const text = readFileSync(`${root}/${name}`, 'utf8');
      const preset = load(text) as { vocabulary: { signature_phrases: string[] }; structure: { use_questions: string } };
      expect(preset.vocabulary.signature_phrases, name).toEqual([]);
      expect(preset.structure.use_questions, name).not.toBe('frequently');
      expect(text, name).not.toContain('Fragment sentences like code comments');
      expect(text, name).not.toContain('- hedging language');
      expect(text, name).toContain('author-approved');
    }
  });
  it('documents the common channel handoff on article, email, social and brand templates', () => {
    for (const name of ['content/blog-post-template.md', 'social/social-post-template.md', 'email/email-campaign-template.md', 'brand/voice-tone-guide-template.md']) {
      const text = readFileSync(`agentic/code/frameworks/media-marketing-kit/templates/${name}`, 'utf8');
      expect(text, name).toContain('applyWritingChannel');
      expect(text, name).toContain('writer-<id>');
      expect(text, name).toContain('review');
    }
  });
});
