import { config } from '../config.js';
import type { RssService } from './rss.service.js';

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
    console.log(`RSS scheduler enabled: every ${config.rssSyncIntervalMinutes} minute(s)`);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const feeds = await this.rss.listFeeds();
      const enabled = feeds.filter((feed) => feed.enabled);
      for (const feed of enabled) {
        try { await this.rss.syncFeed(feed.id); }
        catch (error) { console.error(`RSS sync failed for ${feed.id}:`, error instanceof Error ? error.message : error); }
      }
      const result = await this.rss.processPending(config.rssProcessBatchSize);
      if (enabled.length || result.claimed) console.log('RSS scheduler run:', { feeds: enabled.length, ...result });
    } finally {
      this.running = false;
    }
  }
}
