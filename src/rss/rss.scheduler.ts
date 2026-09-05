import { config } from '../config.js';
import type { RssService } from './rss.service.js';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createLogger, withLogContext } from '../logging/logger.js';

const logger = createLogger('rss.scheduler');

/** In-process MVP scheduler. PostgreSQL row locks keep future multi-worker processing safe. */
export class RssScheduler {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly rss: Pick<RssService, 'listFeeds' | 'syncFeed' | 'processPending'>) {}

  start(): void {
    if (!config.rssSchedulerEnabled || this.timer) return;
    const intervalMs = Math.max(config.rssSyncIntervalMinutes, 1) * 60_000;
    this.timer = setInterval(() => void this.runOnce(), intervalMs);
    void this.runOnce();
    logger.info('rss.scheduler.started', { intervalMs });
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    await withLogContext({ runId: randomUUID() }, async () => {
      const started = performance.now();
      try {
        logger.info('rss.run.started');
        const feeds = await this.rss.listFeeds();
        const enabled = feeds.filter((feed) => feed.enabled);
        for (const feed of enabled) {
          try { await this.rss.syncFeed(feed.id); }
          catch (error) { logger.error('rss.feed.sync.failed', { feedId: feed.id, error }); }
        }
        const result = await this.rss.processPending(config.rssProcessBatchSize);
        logger.info('rss.run.completed', { feeds: enabled.length, ...result, durationMs: Math.round(performance.now() - started) });
      } catch (error) {
        logger.error('rss.run.failed', { error, durationMs: Math.round(performance.now() - started) });
      } finally {
        this.running = false;
      }
    });
  }
}
