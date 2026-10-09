import { afterEach, describe, expect, it, vi } from 'vitest';
import { RssService } from './rss.service.js';
import type { RssRepository, NewRssItem } from './rss.repository.js';
import type { KnowledgeWriter } from '../../../core/contracts.js';

afterEach(() => vi.unstubAllGlobals());
describe('RSS input metadata', () => {
  it('recognizes metadata-only Atom changes and keeps publication separate from updated', async () => {
    let xml = '';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(xml)));
    const entries: NewRssItem[] = [];
    const repo = {
      getFeed: async () => ({ url: 'https://example.com/feed', enabled: true }),
      resolveItemGuid: async (_feedId: string, guid: string) => guid,
      upsertItem: async (_id: string, item: NewRssItem) => { entries.push(item); return true; },
      updateFetchResult: async () => {},
    };
    const service = new RssService(repo as unknown as RssRepository, {} as KnowledgeWriter);
    const atom = (date: string, title: string, published = '') => `<feed xmlns="http://www.w3.org/2005/Atom"><title>Feed</title><entry><id>item</id><title>${title}</title><updated>${date}</updated>${published}<link href="https://example.com/article"/><content>same content</content></entry></feed>`;
    xml = atom('2026-09-01T00:00:00Z', 'first'); await service.syncFeed('feed');
    xml = atom('2026-09-02T00:00:00Z', 'second', '<published>2026-08-01T00:00:00Z</published>'); await service.syncFeed('feed');
    expect(entries[0].publishedAt).toBeUndefined();
    expect(entries[0].updatedAt?.toISOString()).toBe('2026-09-01T00:00:00.000Z');
    expect(entries[1].publishedAt?.toISOString()).toBe('2026-08-01T00:00:00.000Z');
    expect(entries[0].inputHash).not.toBe(entries[1].inputHash);
    expect(entries[0].sourceKey).toBe(entries[1].sourceKey);
  });
});
