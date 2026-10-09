import { afterEach, describe, expect, it, vi } from 'vitest';
import { RssService } from './rss.service.js';
import type { KnowledgeWriter } from '../../../core/contracts.js';
import type { RssItem, RssRepository } from './rss.repository.js';

afterEach(() => vi.unstubAllGlobals());

const item = (overrides: Partial<RssItem> = {}): RssItem => ({
  id: 'item', feedId: 'feed', guid: 'guid', sourceKey: 'rss:feed:guid', inputHash: 'hash',
  url: 'https://example.com/article', rawContent: 'A'.repeat(161), rawContentKind: 'snippet', processingStatus: 'processing',
  ...overrides,
});

function fixture(next: RssItem) {
  const ingest = { ingest: vi.fn(async () => ({ documentId: 'document', status: 'indexed' as const, chunks: 1 })) };
  const finishItem = vi.fn(async () => {});
  const repo = { claimPending: vi.fn(async () => [next]), finishItem };
  return { service: new RssService(repo as unknown as RssRepository, ingest as unknown as KnowledgeWriter), ingest, finishItem };
}

describe('RSS content selection', () => {
  it('fetches the article when an otherwise long RSS snippet is the only content', async () => {
    const article = 'Full article body with substantially more context. '.repeat(10).trim();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(`<html><title>Article</title><article>${article}</article></html>`)));
    const { service, ingest, finishItem } = fixture(item());

    await expect(service.processPending()).resolves.toMatchObject({ indexedFulltext: 1, indexedRss: 0 });
    expect(ingest.ingest).toHaveBeenCalledWith(expect.objectContaining({ content: article }));
    expect(finishItem).toHaveBeenCalledWith('item', 'hash', 'indexed_fulltext', 'document', undefined);
  });

  it('uses a sufficiently long content:encoded body without an extra page fetch', async () => {
    const { service, ingest } = fixture(item({ rawContentKind: 'encoded' }));

    await expect(service.processPending()).resolves.toMatchObject({ indexedRss: 1, indexedFulltext: 0 });
    expect(ingest.ingest).toHaveBeenCalledWith(expect.objectContaining({ content: 'A'.repeat(161) }));
  });

  it('fetches the article instead of indexing Hacker News item metadata', async () => {
    const metadata = `<p>Article URL: <a href="https://example.com/article">https://example.com/article</a></p>
      <p>Comments URL: <a href="https://news.ycombinator.com/item?id=1">https://news.ycombinator.com/item?id=1</a></p>
      <p>Points: 101</p><p># Comments: 130</p>`;
    const article = 'Actual article content with useful context. '.repeat(12).trim();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(`<article><h1>Article</h1><p>${article}</p></article>`)));
    const { service, ingest } = fixture(item({ rawContent: metadata, rawContentKind: 'content' }));

    await expect(service.processPending()).resolves.toMatchObject({ indexedFulltext: 1, indexedRss: 0 });
    expect(ingest.ingest).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('Actual article content') }));
  });

  it('converts full RSS HTML and removes syndication footer markup', async () => {
    const html = `<h2>Update</h2><p>${'Useful release detail. '.repeat(15)}</p><p>The post <a href="/post">Update</a> appeared first on <a href="/">The Blog</a>.</p>`;
    const { service, ingest } = fixture(item({ rawContent: html, rawContentKind: 'encoded' }));

    await expect(service.processPending()).resolves.toMatchObject({ indexedRss: 1 });
    expect(ingest.ingest).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining('## Update') }));
    expect(ingest.ingest).not.toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringMatching(/<p>|appeared first on/) }));
  });
});
