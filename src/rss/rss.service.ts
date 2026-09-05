import { AppError } from '../http/errors.js';
import Parser from 'rss-parser';
import { IngestService, normalizedUrl } from '../ingest/ingest.service.js';
import { RssRepository } from './rss.repository.js';
import { createLogger } from '../logging/logger.js';

const logger = createLogger('rss');

type FeedItem = { guid?: string; id?: string; link?: string; title?: string; pubDate?: string; isoDate?: string; content?: string; contentSnippet?: string; contentEncoded?: string };
const parser = new Parser<Record<string, never>, FeedItem>({ customFields: { item: [['content:encoded', 'contentEncoded']] } });

export class RssService {
  constructor(private readonly repository: RssRepository, private readonly ingest: IngestService) {}

  async addFeed(url: string, title?: string): Promise<string> { return this.repository.upsertFeed(normalizedUrl(url), title); }
  listFeeds() { return this.repository.listFeeds(); }
  deleteFeed(id: string) { return this.repository.deleteFeed(id); }
  setFeedEnabled(id: string, enabled: boolean) { return this.repository.setFeedEnabled(id, enabled); }
  retryItem(id: string) { return this.repository.resetFailed(id); }

  async syncFeed(id: string): Promise<{ fetched: number; queued: number; notModified: boolean }> {
    const feed = await this.repository.getFeed(id);
    if (!feed) throw new AppError('RSS_FEED_NOT_FOUND');
    if (!feed.enabled) throw new AppError('RSS_FEED_DISABLED');
    try {
      const response = await fetch(feed.url, { headers: { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml', ...(feed.etag ? { 'If-None-Match': feed.etag } : {}), ...(feed.lastModified ? { 'If-Modified-Since': feed.lastModified } : {}) } }).catch((cause: unknown) => { throw new AppError('RSS_FETCH_FAILED', { cause }); });
      if (response.status === 304) { await this.repository.updateFetchResult(id, {}); return { fetched: 0, queued: 0, notModified: true }; }
      if (!response.ok) throw new AppError('RSS_FETCH_FAILED');
      const xml = await response.text().catch((cause: unknown) => { throw new AppError('RSS_FETCH_FAILED', { cause }); });
      const parsed = await parser.parseString(xml).catch((cause: unknown) => { throw new AppError('RSS_FETCH_FAILED', { cause }); });
      const items = parsed.items ?? [];
      for (const [index, item] of items.entries()) {
        const guid = item.guid ?? item.id ?? item.link ?? `${feed.url}#${index}:${item.title ?? ''}`;
        await this.repository.upsertItem(id, { guid, title: item.title, url: item.link, publishedAt: item.isoDate || item.pubDate ? new Date(item.isoDate ?? item.pubDate!) : undefined, rawContent: item.contentEncoded ?? item.content ?? item.contentSnippet, rawPayload: item });
      }
      await this.repository.updateFetchResult(id, { title: parsed.title, etag: response.headers.get('etag'), lastModified: response.headers.get('last-modified') });
      return { fetched: items.length, queued: items.length, notModified: false };
    } catch (error) {
      await this.repository.updateFetchResult(id, { error: error instanceof Error ? error.message : 'Unknown RSS error' });
      throw error;
    }
  }

  async processPending(limit = 10): Promise<{ claimed: number; indexedRss: number; indexedFulltext: number; skipped: number; failed: number }> {
    const items = await this.repository.claimPending(Math.min(Math.max(limit, 1), 50));
    const result = { claimed: items.length, indexedRss: 0, indexedFulltext: 0, skipped: 0, failed: 0 };
    for (const item of items) {
      try {
        const outcome = await this.processItem(item);
        await this.repository.finishItem(item.id, outcome.status, outcome.documentId, outcome.error);
        logger[outcome.status === 'failed' ? 'warn' : 'info']('rss.item.processed', { itemId: item.id, feedId: item.feedId, outcome: outcome.status, documentId: outcome.documentId });
        if (outcome.status === 'indexed_rss') result.indexedRss += 1;
        if (outcome.status === 'indexed_fulltext') result.indexedFulltext += 1;
        if (outcome.status === 'skipped') result.skipped += 1;
        if (outcome.status === 'failed') result.failed += 1;
      } catch (error) {
        logger.error('rss.item.failed', { itemId: item.id, feedId: item.feedId, error });
        await this.repository.finishItem(item.id, 'failed', undefined, error instanceof Error ? error.message : 'Unknown processing error');
        result.failed += 1;
      }
    }
    return result;
  }

  private async processItem(item: { id: string; feedId: string; title?: string; url?: string; rawContent?: string }): Promise<{ status: 'indexed_rss' | 'indexed_fulltext' | 'skipped' | 'failed'; documentId?: string; error?: string }> {
    // Feed-provided full content is preferred: it is stable, avoids anti-bot blocks, and is already tied to the entry.
    if (this.hasUsableRssContent(item.rawContent)) {
      const outcome = await this.ingest.ingest({ sourceType: 'text', source: `rss:${item.feedId}:${item.id}`, title: item.title, content: item.rawContent! });
      return outcome.status === 'duplicate'
        ? { status: 'skipped', documentId: outcome.documentId }
        : { status: 'indexed_rss', documentId: outcome.documentId };
    }
    if (!item.url) return { status: 'failed', error: 'RSS item has no usable content or article URL' };
    try {
      const outcome = await this.ingestUrl(item.url, item.title);
      return outcome.status === 'duplicate'
        ? { status: 'skipped', documentId: outcome.documentId }
        : { status: 'indexed_fulltext', documentId: outcome.documentId };
    } catch (error) {
      return { status: 'failed', error: error instanceof Error ? error.message : 'Could not fetch article and RSS has no usable content' };
    }
  }

  private hasUsableRssContent(content: string | undefined): boolean {
    // Short RSS descriptions rarely contain enough context for semantic retrieval.
    return (content?.replace(/\s+/g, ' ').trim().length ?? 0) >= 160;
  }

  private async ingestUrl(url: string, title?: string) {
    // Use the same URL parsing path as the HTTP ingest endpoint, without making an internal HTTP call.
    const { parseUrl } = await import('../ingest/parsers/url.parser.js');
    const canonical = normalizedUrl(url); const parsed = await parseUrl(canonical);
    return this.ingest.ingest({ sourceType: 'url', source: canonical, url: canonical, title: parsed.title ?? title, content: parsed.content, documentId: (await import('../ingest/ingest.service.js')).sha256(canonical) });
  }
}
