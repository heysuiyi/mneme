import { config } from '../../../runtime/config.js';
import type { RssService } from './rss.service.js';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createLogger, withLogContext } from '../../../runtime/logging/logger.js';
import type { RunRecorder } from '../../../runtime/analytics/analytics.service.js';
import { AppError } from '../../../shared/errors.js';
import type { SchedulerRepository } from './scheduler.repository.js';

const logger = createLogger('rss.scheduler');

/** In-process MVP scheduler. PostgreSQL row locks keep future multi-worker processing safe. */
export class RssScheduler {
  private timer?: NodeJS.Timeout;
  private running = false;
  private enabled = config.rssSchedulerEnabled;
  private currentRunId: string | null = null;
  private lastFinishedAt: string | null = null;
  private nextRunAt: string | null = null;
  private settingsQueue: Promise<unknown> = Promise.resolve();

  constructor(private readonly rss: Pick<RssService, 'listFeeds' | 'syncFeed' | 'processPending'>, private readonly recorder?: RunRecorder, private readonly settings?: SchedulerRepository) {}

  async initialize(): Promise<void> {
    if (this.settings) {
      this.enabled = await this.settings.loadEnabled(config.rssSchedulerEnabled);
      this.lastFinishedAt = await this.settings.latestFinishedAt();
    }
  }

  getStatus() {
    return { enabled: this.enabled, running: this.running, currentRunId: this.currentRunId,
      lastFinishedAt: this.lastFinishedAt, nextRunAt: this.nextRunAt,
      intervalMinutes: Math.max(config.rssSyncIntervalMinutes, 1), batchSize: config.rssProcessBatchSize };
  }

  setEnabled(enabled: boolean) {
    const change = this.settingsQueue.then(async () => {
      await this.settings?.saveEnabled(enabled);
      this.enabled = enabled;
      if (enabled) this.schedule(); else this.stop();
      return this.getStatus();
    });
    this.settingsQueue = change.catch(() => {});
    return change;
  }

  async trigger(): Promise<{ runId: string }> {
    if (this.running) throw new AppError('RSS_SCHEDULER_RUNNING');
    this.running = true;
    const runId = this.currentRunId = randomUUID();
    try { await this.recorder?.startRun(runId); }
    catch (error) { this.running = false; this.currentRunId = null; throw error; }
    void this.execute(runId, !!this.recorder);
    return { runId };
  }

  private schedule(): void {
    if (this.timer) return;
    const intervalMs = Math.max(config.rssSyncIntervalMinutes, 1) * 60_000;
    this.nextRunAt = new Date(Date.now() + intervalMs).toISOString();
    this.timer = setInterval(() => {
      this.nextRunAt = new Date(Date.now() + intervalMs).toISOString();
      void this.runOnce();
    }, intervalMs);
  }

  start(): void {
    if (!this.enabled || this.timer) return;
    const intervalMs = Math.max(config.rssSyncIntervalMinutes, 1) * 60_000;
    this.schedule();
    void this.runOnce();
    logger.info('rss.scheduler.started', { intervalMs });
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.nextRunAt = null;
  }

  async runOnce(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const runId = this.currentRunId = randomUUID();
    await this.execute(runId, false);
  }

  private async execute(runId: string, alreadyRecorded: boolean): Promise<void> {
    await withLogContext({ runId }, async () => {
      const started = performance.now();
      let status: 'completed' | 'partial' | 'failed' = 'failed';
      const counters: Record<string, number> = { feeds: 0, syncedFeeds: 0, failedFeeds: 0, fetched: 0, queued: 0, notModifiedFeeds: 0, claimed: 0, indexedRss: 0, indexedFulltext: 0, skipped: 0, failed: 0 };
      let recorded = alreadyRecorded;
      try {
        try { if (!recorded) { await this.recorder?.startRun(runId); recorded = !!this.recorder; } }
        catch (error) { logger.error('rss.run.record.failed', { error }); }
        logger.info('rss.run.started');
        const feeds = await this.rss.listFeeds();
        const enabled = feeds.filter((feed) => feed.enabled);
        counters.feeds = enabled.length;
        for (const feed of enabled) {
          try {
            const sync = await this.rss.syncFeed(feed.id);
            counters.syncedFeeds += 1; counters.fetched += sync.fetched; counters.queued += sync.queued;
            if (sync.notModified) counters.notModifiedFeeds += 1;
          }
          catch (error) { counters.failedFeeds += 1; logger.error('rss.feed.sync.failed', { feedId: feed.id, error }); }
        }
        const result = await this.rss.processPending(config.rssProcessBatchSize);
        Object.assign(counters, result);
        status = counters.failedFeeds > 0 || result.failed > 0 ? 'partial' : 'completed';
        logger.info('rss.run.completed', { feeds: enabled.length, ...result, durationMs: Math.round(performance.now() - started) });
      } catch (error) {
        logger.error('rss.run.failed', { error, durationMs: Math.round(performance.now() - started) });
      } finally {
        if (recorded) {
          try { await this.recorder!.finishRun(runId, status, Math.round(performance.now() - started), counters); }
          catch (error) { logger.error('rss.run.record.failed', { error }); }
        }
        this.running = false;
        this.currentRunId = null;
        this.lastFinishedAt = new Date().toISOString();
      }
    });
  }
}
