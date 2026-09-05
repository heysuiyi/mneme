import { describe, expect, it } from 'vitest';
import { RssScheduler } from './rss.scheduler.js';

describe('RssScheduler', () => {
  it('syncs enabled feeds only, then processes pending items', async () => {
    const synced: string[] = []; let processed = 0;
    const scheduler = new RssScheduler({
      listFeeds: async () => [{ id: 'enabled', url: 'https://example.com/a', enabled: true }, { id: 'disabled', url: 'https://example.com/b', enabled: false }],
      syncFeed: async (id: string) => { synced.push(id); return { fetched: 0, queued: 0, notModified: false }; },
      processPending: async () => { processed += 1; return { claimed: 0, indexedRss: 0, indexedFulltext: 0, skipped: 0, failed: 0 }; },
    });
    await scheduler.runOnce();
    expect(synced).toEqual(['enabled']);
    expect(processed).toBe(1);
  });
});
