import { afterEach, describe, expect, it, vi } from 'vitest';
import { RssScheduler } from './rss.scheduler.js';
import { configureLogging } from '../../../runtime/logging/logger.js';

afterEach(() => configureLogging({ level: 'info' }));

describe('RssScheduler', () => {
  it('does not launch a manual run when persistence fails and allows retry', async () => {
    const rss = { listFeeds: vi.fn().mockResolvedValue([]), syncFeed: vi.fn(), processPending: vi.fn().mockResolvedValue({ claimed: 0, indexedRss: 0, indexedFulltext: 0, skipped: 0, failed: 0 }) };
    const recorder = { startRun: vi.fn().mockRejectedValueOnce(new Error('db')).mockResolvedValue(undefined), finishRun: vi.fn().mockResolvedValue(undefined) };
    const scheduler = new RssScheduler(rss, recorder);
    await expect(scheduler.trigger()).rejects.toThrow('db');
    expect(rss.listFeeds).not.toHaveBeenCalled();
    expect(scheduler.getStatus()).toMatchObject({ running: false, currentRunId: null });
    await scheduler.trigger();
    await vi.waitFor(() => expect(rss.processPending).toHaveBeenCalledOnce());
  });

  it('disabling automatic scheduling keeps the active run alive', async () => {
    let release!: (feeds: []) => void;
    const feeds = new Promise<[]>(resolve => { release = resolve; });
    const processPending = vi.fn().mockResolvedValue({ claimed: 0, indexedRss: 0, indexedFulltext: 0, skipped: 0, failed: 0 });
    const scheduler = new RssScheduler({ listFeeds: () => feeds, syncFeed: vi.fn(), processPending });
    await scheduler.trigger();
    await scheduler.setEnabled(false);
    expect(scheduler.getStatus()).toMatchObject({ enabled: false, running: true, nextRunAt: null });
    release([]);
    await vi.waitFor(() => expect(scheduler.getStatus().running).toBe(false));
    expect(processPending).toHaveBeenCalledOnce();
  });
  it('reserves manual runs before persistence and rejects overlapping triggers', async () => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const recorder = { startRun: vi.fn(() => pending), finishRun: vi.fn().mockResolvedValue(undefined) };
    const scheduler = new RssScheduler({ listFeeds: async () => [], syncFeed: vi.fn(), processPending: async () => ({ claimed: 0, indexedRss: 0, indexedFulltext: 0, skipped: 0, failed: 0 }) }, recorder);
    const first = scheduler.trigger();
    expect(scheduler.getStatus().running).toBe(true);
    await expect(scheduler.trigger()).rejects.toMatchObject({ code: 'RSS_SCHEDULER_RUNNING' });
    await scheduler.runOnce();
    expect(recorder.startRun).toHaveBeenCalledOnce();
    release();
    const { runId } = await first;
    await vi.waitFor(() => expect(scheduler.getStatus().running).toBe(false));
    expect(recorder.finishRun).toHaveBeenCalledWith(runId, 'completed', expect.any(Number), expect.any(Object));
  });

  it('loads persisted settings, saves before applying and permits manual runs while disabled', async () => {
    const settings = { loadEnabled: vi.fn().mockResolvedValue(false), saveEnabled: vi.fn().mockRejectedValueOnce(new Error('db')).mockResolvedValue(undefined), latestFinishedAt: async () => '2026-09-07T00:00:00.000Z' };
    const scheduler = new RssScheduler({ listFeeds: async () => [], syncFeed: vi.fn(), processPending: async () => ({ claimed: 0, indexedRss: 0, indexedFulltext: 0, skipped: 0, failed: 0 }) }, undefined, settings);
    await scheduler.initialize();
    scheduler.start();
    expect(scheduler.getStatus()).toMatchObject({ enabled: false, nextRunAt: null, lastFinishedAt: '2026-09-07T00:00:00.000Z' });
    await expect(scheduler.setEnabled(true)).rejects.toThrow('db');
    expect(scheduler.getStatus().enabled).toBe(false);
    await scheduler.trigger();
    await vi.waitFor(() => expect(scheduler.getStatus().running).toBe(false));
    try {
      await scheduler.setEnabled(true);
      expect(scheduler.getStatus().nextRunAt).not.toBeNull();
      await scheduler.setEnabled(false);
      expect(scheduler.getStatus().nextRunAt).toBeNull();
    } finally { scheduler.stop(); }
  });
  it('persists partial failures and accumulated sync and processing counters', async () => {
    const recorder = { startRun: vi.fn().mockResolvedValue(undefined), finishRun: vi.fn().mockResolvedValue(undefined) };
    const scheduler = new RssScheduler({
      listFeeds: async () => ['a', 'b'].map(id => ({ id, enabled: true, url: 'https://example.com' })),
      syncFeed: vi.fn().mockResolvedValueOnce({ fetched: 3, queued: 2, notModified: false }).mockRejectedValueOnce(new Error('upstream')),
      processPending: async () => ({ claimed: 2, indexedRss: 1, indexedFulltext: 0, skipped: 0, failed: 1 }),
    }, recorder);
    await scheduler.runOnce();
    expect(recorder.finishRun).toHaveBeenCalledWith(recorder.startRun.mock.calls[0][0], 'partial', expect.any(Number), expect.objectContaining({ feeds: 2, syncedFeeds: 1, failedFeeds: 1, fetched: 3, queued: 2, claimed: 2, failed: 1 }));
  });

  it('persists fatal failures and keeps processing when recording is unavailable', async () => {
    const recorder = { startRun: vi.fn().mockResolvedValue(undefined), finishRun: vi.fn().mockRejectedValue(new Error('storage')) };
    const rss = { listFeeds: vi.fn().mockRejectedValueOnce(new Error('feeds')).mockResolvedValue([]), syncFeed: vi.fn(), processPending: vi.fn().mockResolvedValue({ claimed: 0, indexedRss: 0, indexedFulltext: 0, skipped: 0, failed: 0 }) };
    const scheduler = new RssScheduler(rss, recorder);
    await scheduler.runOnce();
    expect(recorder.finishRun).toHaveBeenCalledWith(expect.any(String), 'failed', expect.any(Number), expect.any(Object));
    recorder.startRun.mockRejectedValueOnce(new Error('storage'));
    await scheduler.runOnce();
    expect(rss.processPending).toHaveBeenCalledOnce();
  });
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
