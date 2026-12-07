/**
 * Integration tests for Research Framework
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  SemanticScholarClient,
  CrossRefClient,
  ArxivClient,
  UnpaywallClient,
  CacheManager,
} from '../../../src/research/index.js';
import {
  ResearchErrorCode,
  ResearchError,
} from '../../../src/research/types.js';
import type { ResearchPaper } from '../../../src/research/types.js';

describe('Research Framework Integration', () => {
  let testCacheDir: string;
  let cacheManager: CacheManager;

  beforeEach(async () => {
    testCacheDir = await fs.mkdtemp(join(tmpdir(), 'research-integration-'));
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected fetch'); }));
    cacheManager = new CacheManager({
      cacheDir: testCacheDir,
      defaultTtl: 3600,
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await fs.rm(testCacheDir, { recursive: true, force: true });
  });

  describe('Client initialization', () => {
    it('should create SemanticScholarClient', () => {
      const client = new SemanticScholarClient();
      expect(client).toBeDefined();
    });

    it('should create CrossRefClient', () => {
      const client = new CrossRefClient();
      expect(client).toBeDefined();
    });

    it('should create ArxivClient', () => {
      const client = new ArxivClient();
      expect(client).toBeDefined();
    });

    it('should create UnpaywallClient', () => {
      const client = new UnpaywallClient({ email: 'test@example.com' });
      expect(client).toBeDefined();
    });
  });

  describe('Cache integration', () => {
    it('should cache and retrieve data', async () => {
      const key = cacheManager.generateKey('semantic-scholar', {
        doi: '10.1234/test',
      });

      const testData = {
        id: '123',
        title: 'Test Paper',
        authors: [],
        year: 2024,
        source: 'semantic-scholar' as const,
        retrievedAt: new Date().toISOString(),
      };

      // Set cache
      await cacheManager.set(key, testData, 'semantic-scholar');

      // Get from cache
      const cached = await cacheManager.get(key);

      expect(cached).toEqual(testData);
      const reader = new CacheManager({ cacheDir: testCacheDir });
      expect(await reader.get(key)).toEqual(testData);
      const diskEntry = JSON.parse(await fs.readFile(
        join(testCacheDir, key.slice(0, 2), `${key}.json`), 'utf8'));
      expect(diskEntry.data).toEqual(testData);
    });

    it('should handle cache miss gracefully', async () => {
      const key = 'nonexistent-key';
      const result = await cacheManager.get(key);

      expect(result).toBeNull();
    });

    it('should generate consistent cache keys', () => {
      const key1 = cacheManager.generateKey('crossref', {
        doi: '10.1234/test',
        query: 'machine learning',
      });

      const key2 = cacheManager.generateKey('crossref', {
        query: 'machine learning',
        doi: '10.1234/test',
      });

      expect(key1).toBe(key2);
    });
  });

  describe('Type compatibility', () => {
    it('should have compatible ResearchPaper types across clients', async () => {
      const responses = [
        { paperId: '123', title: 'Test', authors: [], year: 2024 },
        { message: { DOI: '10.1234/test', title: ['Test'], published: { 'date-parts': [[2024]] } } },
        '<feed><entry><id>https://arxiv.org/abs/2401.00001</id><title>Test</title>' +
          '<published>2024-01-01</published></entry></feed>',
        { doi: '10.1234/test', title: 'Test', year: 2024 },
      ];
      const fetchFixture = vi.fn();
      for (const response of responses) {
        fetchFixture.mockResolvedValueOnce(new Response(
          typeof response === 'string' ? response : JSON.stringify(response)));
      }
      vi.stubGlobal('fetch', fetchFixture);
      const papers: ResearchPaper[] = await Promise.all([
        new SemanticScholarClient().getPaperByDoi('10.1234/test'),
        new CrossRefClient().getPaperByDoi('10.1234/test'),
        new ArxivClient().getPaperById('2401.00001'),
        new UnpaywallClient({ email: 'test@example.com' }).getPaperByDoi('10.1234/test'),
      ]);
      expect(papers).toHaveLength(4);
      expect(fetchFixture).toHaveBeenCalledTimes(4);
      expect(papers.map(paper => paper.source)).toEqual([
        'semantic-scholar', 'crossref', 'arxiv', 'unpaywall',
      ]);
      for (const paper of papers) {
        expect(paper).toMatchObject({ title: 'Test', authors: [], year: 2024 });
        expect(paper.id).toBeTruthy();
        expect(Number.isFinite(Date.parse(paper.retrievedAt))).toBe(true);
      }
    });
  });

  describe('Error code consistency', () => {
    it('should have consistent error codes', () => {
      const error = new ResearchError(
        ResearchErrorCode.RF_100,
        'Test error'
      );

      expect(error.code).toBe(ResearchErrorCode.RF_100);
      expect(error.message).toBe('Test error');
      expect(error.name).toBe('ResearchError');
    });
  });

  describe('Rate limiting across clients', () => {
    it('should respect rate limits independently', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const fetchFixture = vi.fn(async (url: string) => new Response(JSON.stringify(
        url.includes('crossref')
          ? { message: { DOI: '10.1234/test', title: ['CrossRef'] } }
          : { paperId: '123', title: 'Semantic Scholar', authors: [] },
      )));
      vi.stubGlobal('fetch', fetchFixture);
      const rateLimit = { maxTokens: 1, refillRate: 1, currentTokens: 1, lastRefill: Date.now() };
      const ssClient = new SemanticScholarClient({ rateLimit: { ...rateLimit } });
      const crClient = new CrossRefClient({ rateLimit: { ...rateLimit } });
      expect(ssClient).toBeDefined();
      expect(crClient).toBeDefined();

      await ssClient.getPaperByDoi('10.1234/first');
      let secondSettled = false;
      const second = ssClient.getPaperByDoi('10.1234/second').then(paper => {
        secondSettled = true;
        return paper;
      });
      // CrossRef's first token remains available while SS's second request waits.
      const crossref = await crClient.getPaperByDoi('10.1234/test');
      expect(crossref.title).toBe('CrossRef');
      expect(fetchFixture).toHaveBeenCalledTimes(2);
      expect(secondSettled).toBe(false);
      await vi.advanceTimersByTimeAsync(999);
      expect(fetchFixture).toHaveBeenCalledTimes(2);
      expect(secondSettled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect((await second).title).toBe('Semantic Scholar');
      expect(fetchFixture).toHaveBeenCalledTimes(3);
    });
  });
});
