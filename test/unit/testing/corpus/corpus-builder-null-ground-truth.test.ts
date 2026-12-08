import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { CorpusBuilder, CorpusBuilders } from '../../../../src/testing/corpus/corpus-builder.js';

describe('CorpusBuilder null object ground truth', () => {
  let testDir: string;

  beforeEach(async () => {
    testDir = await fs.mkdtemp(path.join(os.tmpdir(), 'corpus-null-ground-truth-'));
  });

  afterEach(async () => {
    await fs.rm(testDir, { recursive: true, force: true });
  });

  it.each([true, false])('reports null as invalid with required fields=%s', (withRequiredFields) => {
    const builder = new CorpusBuilder({
      type: 'codebases',
      name: 'Null ground truth regression',
      description: 'Synthetic object labels',
      schema: {
        groundTruthType: 'object',
        requiredFields: withRequiredFields ? ['language', 'framework', 'techStack'] : undefined,
        formatDescription: 'Codebase metadata'
      },
      linkedNFRs: []
    });
    builder.addItem({ id: 'invalid-object', content: 'synthetic', groundTruth: null });

    const result = builder.validate();

    expect(result.valid).toBe(false);
    expect(result.errors).toEqual(['Item invalid-object: Ground truth should be object, got null']);
  });

  it('rejects export through the normal invalid-corpus error before writing files', async () => {
    const builder = CorpusBuilders.codebases();
    builder.addItem({ id: 'invalid-object', content: 'synthetic', groundTruth: null });

    await expect(builder.export({
      outputDir: path.join(testDir, 'export'),
      version: '1.0.0'
    })).rejects.toThrow(
      'Cannot export invalid corpus: Item invalid-object: Ground truth should be object, got null'
    );
    expect(await fs.readdir(testDir)).toEqual([]);
  });
});
