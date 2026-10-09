import { afterEach, describe, expect, it, vi } from 'vitest';
import { SearchService } from './search.service.js';
import type { ElasticsearchService } from '../storage/elasticsearch/elasticsearch.service.js';
import type { DocumentsRepository } from '../storage/documents.repository.js';
import type { KnowledgeChunk } from '../storage/types.js';
import { configureLogging } from '../../runtime/logging/logger.js';

const chunk = (id: string, content: string, date?: string): KnowledgeChunk => ({ id, documentId: id, version: 1, chunkIndex: 1, sourceType: 'text', source: id, content, contentHash: id, vector: [1], createdAt: '2026-09-01T00:00:00Z', ingestedAt: '2026-09-01T00:00:00Z', publishedAt: date });
function fixture(lexical: KnowledgeChunk[], semantic: KnowledgeChunk[] = lexical) {
  configureLogging({ level: 'error', sink: () => {} });
  const embeddings = { embed: vi.fn(async () => [[1]]) };
  const es = {
    client: { search: vi.fn(async (request: { knn?: unknown }) => ({ hits: { hits: (request.knn ? semantic : lexical).map((source, i) => ({ _source: source, _score: 10 - i })) } })) },
    getWindow: vi.fn(async (_id: string, _version: number, _from: number, _to: number) => [] as KnowledgeChunk[]),
  };
  const repo = { currents: vi.fn(async (ids: string[]) => [...new Map([...lexical, ...semantic].map((c) => [c.documentId, c])).values()].filter((c) => ids.includes(c.documentId)).map((c) => ({ documentId: c.documentId, version: c.version, publishedAt: c.publishedAt, ingestedAt: c.ingestedAt }))) };
  const upgrades = { request: vi.fn() };
  return { es, repo, embeddings, upgrades, search: new SearchService(embeddings, es as unknown as ElasticsearchService, repo as unknown as DocumentsRepository, upgrades) };
}
afterEach(() => configureLogging({ level: 'info' }));

describe('retrieval regressions', () => {
  it('handles early ES rejection while embedding is still pending', async () => {
    const f = fixture([]);
    f.es.client.search.mockRejectedValue(new Error('ES down'));
    f.embeddings.embed.mockImplementation(async () => { await new Promise((r) => setTimeout(r, 20)); return [[1]]; });
    await expect(f.search.search({ query: 'q' })).rejects.toThrow('ES down');
    await new Promise((r) => setTimeout(r, 40)); // Vitest fails this test on any unhandled rejection.
  });

  it('exact requires literal matching and never calls embeddings', async () => {
    const f = fixture([chunk('match', 'reasoning_effort=max'), chunk('near', 'reasoning_effort max')]);
    const result = await f.search.search({ query: 'reasoning_effort=max', limit: 5, mode: 'exact' });
    expect(result.map((r) => r.documentId)).toEqual(['match']);
    expect(f.embeddings.embed).not.toHaveBeenCalled();
  });

  it('explore uses a larger candidate pool and stronger semantic weight', async () => {
    const a = chunk('a', 'lexical'); const b = chunk('b', 'semantic');
    const f = fixture([a, b], [b, a]);
    const balanced = await f.search.search({ query: 'q', limit: 1, time: { preferRecent: false } });
    const firstSize = (f.es.client.search.mock.calls[0][0] as { size?: number }).size;
    f.es.client.search.mockClear();
    const explore = await f.search.search({ query: 'q', limit: 1, mode: 'explore', time: { preferRecent: false } });
    expect((f.es.client.search.mock.calls[0][0] as { size?: number }).size).toBeGreaterThan(firstSize!);
    expect(explore[0].score).not.toBe(balanced[0].score);
  });

  it('context fetches same-version neighbours and removes overlap', async () => {
    const hit = chunk('a', 'middle tail');
    const f = fixture([hit]);
    f.es.getWindow.mockResolvedValue([{ ...hit, content: 'head middle' }, hit, { ...hit, content: 'tail end' }]);
    const result = await f.search.search({ query: 'middle', limit: 1, depth: 'context' });
    expect(result[0].content).toBe('head middle tail end');
    expect(f.es.getWindow).toHaveBeenCalledWith('a', 1, 0, 2, 1);
    expect(result[0]).not.toHaveProperty('vector');
    expect(f.upgrades.request).toHaveBeenCalledWith('a', 1, 1);
  });

  it.each([3, 4])('preserves repeated source text when joining disjoint v%s chunks', async (chunkingVersion) => {
    const hit = { ...chunk('a', 'same'), chunkingVersion };
    const f = fixture([hit]);
    f.repo.currents.mockImplementation(async () => [{ documentId: 'a', version: 1, publishedAt: undefined, ingestedAt: '', activeChunkingVersion: chunkingVersion }]);
    f.es.getWindow.mockResolvedValue([{ ...hit, content: 'prefix same' }, hit, { ...hit, content: 'same suffix' }]);
    const result = await f.search.search({ query: 'same', limit: 1, depth: 'context' });
    expect(result[0].content).toBe('prefix samesamesame suffix');
    expect(f.es.getWindow).toHaveBeenCalledWith('a', 1, 0, 2, chunkingVersion);
  });

  it('enforces time boundaries including unknown dates, with identical ES filters', async () => {
    const f = fixture([chunk('from', 'q', '2026-09-01T00:00:00Z'), chunk('to', 'q', '2026-09-02T00:00:00Z'), chunk('unknown', 'q')]);
    const result = await f.search.search({ query: 'q', limit: 5, time: { from: '2026-09-01T00:00:00Z', to: '2026-09-02T00:00:00Z' } });
    expect(result.map((r) => r.documentId)).toEqual(['from']);
    const calls = f.es.client.search.mock.calls.map(([r]) => r as any);
    expect(calls[0].query.bool.filter).toEqual(calls[1].knn.filter);
    expect(result[0].publishedAt).toBe('2026-09-01T00:00:00Z');
  });

  it.each(['2026-02-30T00:00:00Z', '2026-09-01', ''])('rejects invalid date %s', async (from) => {
    const f = fixture([]);
    await expect(f.search.search({ query: 'q', limit: 5, time: { from } })).rejects.toMatchObject({ code: 'SEARCH_TIME_INVALID' });
    expect(f.es.client.search).not.toHaveBeenCalled();
  });

  it('filters unpublished candidates in batches and checks versions after reading context', async () => {
    const f = fixture([chunk('a', 'q')]);
    f.repo.currents.mockResolvedValueOnce([{ documentId: 'a', version: 1, publishedAt: undefined, ingestedAt: '' }]).mockResolvedValueOnce([]);
    expect(await f.search.search({ query: 'q', limit: 1, depth: 'context' })).toEqual([]);
  });
});
