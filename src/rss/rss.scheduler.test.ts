import { afterEach, describe, expect, it, vi } from 'vitest';
import { RssScheduler } from './rss.scheduler.js';
import { configureLogging } from '../logging/logger.js';

afterEach(() => configureLogging({ level: 'info' }));

describe('RssScheduler', () => {
  it('records a failed run and recovers on the next run', async () => {
    const records: Record<string, unknown>[] = [];
    configureLogging({ level: 'info', sink: (line) => { records.push(JSON.parse(line)); } });
    const listFeeds = vi.fn().mockRejectedValueOnce(new Error('database unavailable')).mockResolvedValue([]);
    const scheduler = new RssScheduler({
      listFeeds,
      syncFeed: vi.fn(),
      processPending: async () => ({ claimed: 0, indexedRss: 0, indexedFulltext: 0, skipped: 0, failed: 0 }),
    });
    await expect(scheduler.runOnce()).resolves.toBeUndefined();
    await scheduler.runOnce();
    const failed = records.find((record) => record.event === 'rss.run.failed');
    const completed = records.find((record) => record.event === 'rss.run.completed');
    expect(failed?.runId).toBeTruthy();
    expect(completed?.runId).toBeTruthy();
    expect(completed?.runId).not.toBe(failed?.runId);
  });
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
