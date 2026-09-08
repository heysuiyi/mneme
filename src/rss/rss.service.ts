import { AppError, errorCatalog } from '../http/errors.js';
import Parser from 'rss-parser';
import * as cheerio from 'cheerio';
import { IngestService, normalizedUrl, sha256 } from '../ingest/ingest.service.js';
import { htmlToStructuredText } from '../ingest/parsers/url.parser.js';
import { RssRepository, type RssContentKind, type RssItem } from './rss.repository.js';
import { createLogger } from '../logging/logger.js';

const logger = createLogger('rss');

type FeedItem = { guid?: string; id?: string; link?: string; title?: string; pubDate?: string; isoDate?: string; updated?: string; published?: string; content?: string; contentSnippet?: string; contentEncoded?: string };
const parser = new Parser<Record<string, never>, FeedItem>({ customFields: { item: [['content:encoded', 'contentEncoded'], ['updated', 'updated'], ['published', 'published']] } });

export class RssService {
  constructor(private readonly repository: RssRepository, private readonly ingest: IngestService) {}

  async addFeed(url: string, title?: string): Promise<string> { return this.repository.upsertFeed(normalizedUrl(url), title); }
  recoverProcessing() { return this.repository.recoverProcessing(); }
  listFeeds() { return this.repository.listFeeds(); }
  async listItems(options: { status?: string; feedId?: string; page: number; limit: number }) {
    const result = await this.repository.listItems(options);
    return { ...result, items: result.items.map(({ storedError, ...item }: { storedError: string | null; status: string }) => {
      let errorMessage: string | null = null;
      if (item.status === 'failed') {
        const known = Object.values(errorCatalog).find(([, message]) => message === storedError);
        errorMessage = known?.[1] ?? (storedError === 'RSS item has no usable content or article URL'
          ? '条目缺少可用正文和文章地址' : '条目处理失败，请通过条目标识查询服务日志');
      }
      return { ...item, errorMessage };
    }) };
  }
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
      let queued = 0;
      for (const item of items) {
        const upstreamGuid = item.guid ?? item.id ?? item.link;
        if (!upstreamGuid) { logger.warn('rss.item.skipped', { feedId: id }); continue; }
        const url = item.link ? normalizedUrl(item.link) : undefined;
        const guid = await this.repository.resolveItemGuid(id, upstreamGuid, url);
        const sourceKey = `rss:${id}:${guid}`;
        const [rawContent, rawContentKind]: [string | undefined, RssContentKind | undefined] = item.contentEncoded
          ? [item.contentEncoded, 'encoded']
          : item.content
            ? [item.content, 'content']
            : item.contentSnippet
              ? [item.contentSnippet, 'snippet']
              : [undefined, undefined];
        const validDate = (value?: string) => value && Number.isFinite(Date.parse(value)) ? new Date(value) : undefined;
        // rss-parser substitutes Atom updated for pubDate; do not present that as publication.
        const isAtom = /<(?:[\w-]+:)?feed[\s>]/.test(xml);
        const publishedAt = validDate(isAtom ? item.published : item.isoDate ?? item.pubDate);
        const updatedAt = validDate(item.updated);
        const inputHash = sha256(JSON.stringify([rawContent ?? '', rawContentKind ?? null, item.title ?? null, url ?? null, publishedAt ?? null, updatedAt ?? null]));
        if (await this.repository.upsertItem(id, { guid, sourceKey, inputHash, title: item.title, url, publishedAt, updatedAt, rawContent, rawContentKind, rawPayload: item })) queued += 1;
      }
      await this.repository.updateFetchResult(id, { title: parsed.title, etag: response.headers.get('etag'), lastModified: response.headers.get('last-modified') });
      return { fetched: items.length, queued, notModified: false };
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
        await this.repository.finishItem(item.id, item.inputHash, outcome.status, outcome.documentId, outcome.error);
        logger[outcome.status === 'failed' ? 'warn' : 'info']('rss.item.processed', { itemId: item.id, feedId: item.feedId, outcome: outcome.status, documentId: outcome.documentId });
        if (outcome.status === 'indexed_rss') result.indexedRss += 1;
        if (outcome.status === 'indexed_fulltext') result.indexedFulltext += 1;
        if (outcome.status === 'skipped') result.skipped += 1;
        if (outcome.status === 'failed') result.failed += 1;
      } catch (error) {
        logger.error('rss.item.failed', { itemId: item.id, feedId: item.feedId, error });
        await this.repository.finishItem(item.id, item.inputHash, 'failed', undefined, error instanceof Error ? error.message : 'Unknown processing error');
        result.failed += 1;
      }
    }
    return result;
  }

  private async processItem(item: RssItem): Promise<{ status: 'indexed_rss' | 'indexed_fulltext' | 'skipped' | 'failed'; documentId?: string; error?: string }> {
    // Feed-provided full content is preferred: it is stable, avoids anti-bot blocks, and is already tied to the entry.
    const rssContent = item.rawContent ? cleanRssContent(item.rawContent) : undefined;
    if (this.hasUsableRssContent(rssContent, item.rawContentKind)) {
      const outcome = await this.ingest.ingest({ sourceType: 'rss', source: item.sourceKey, sourceKey: item.sourceKey, url: item.url, title: item.title, publishedAt: item.publishedAt, updatedAt: item.updatedAt, content: rssContent! });
      return outcome.status === 'duplicate'
        ? { status: 'skipped', documentId: outcome.documentId }
        : { status: 'indexed_rss', documentId: outcome.documentId };
    }
    if (!item.url) return { status: 'failed', error: 'RSS item has no usable content or article URL' };
    try {
      const outcome = await this.ingestUrl(item.url, item.title, item.sourceKey, item.publishedAt, item.updatedAt);
      return outcome.status === 'duplicate'
        ? { status: 'skipped', documentId: outcome.documentId }
        : { status: 'indexed_fulltext', documentId: outcome.documentId };
    } catch (error) {
      return { status: 'failed', error: error instanceof Error ? error.message : 'Could not fetch article and RSS has no usable content' };
    }
  }

  private hasUsableRssContent(content: string | undefined, kind: RssContentKind | undefined): boolean {
    // Snippets are descriptions, not article bodies. Undefined is a legacy row, so prefer
    // extracting its URL as well rather than preserving a possibly truncated old entry.
    if (kind === 'snippet' || kind === undefined) return false;
    if (content && isRssMetadataOnly(content)) return false;
    // Short RSS descriptions rarely contain enough context for semantic retrieval.
    return (content?.replace(/\s+/g, ' ').trim().length ?? 0) >= 160;
  }

  private async ingestUrl(url: string, title?: string, sourceKey?: string, publishedAt?: string, updatedAt?: string) {
    // Use the same URL parsing path as the HTTP ingest endpoint, without making an internal HTTP call.
    const { parseUrl } = await import('../ingest/parsers/url.parser.js');
    const canonical = normalizedUrl(url); const parsed = await parseUrl(canonical);
    return this.ingest.ingest({ sourceType: sourceKey ? 'rss' : 'url', source: sourceKey ?? canonical, sourceKey, url: canonical, title: parsed.title ?? title, publishedAt, updatedAt, content: parsed.content, documentId: sourceKey ? undefined : sha256(canonical) });
  }
}

export function isRssMetadataOnly(content: string): boolean {
  const $ = cheerio.load(content);
  const text = $.root().text().replace(/\s+/g, ' ').trim();
  return text.length < 1000 && /^Article URL:.*Comments URL:.*Points:\s*\d+.*# Comments:\s*\d+$/i.test(text);
}

export function cleanRssContent(content: string): string {
  if (!/<[a-z][\s\S]*>/i.test(content)) return content.trim();
  const $ = cheerio.load(content);
  $('script,style,noscript,template,form,button,input,textarea,select').remove();
  $('p').filter((_, element) => /\bappeared first on\b/i.test($(element).text())).remove();
  // RSS bodies are fragments, not full web pages; preserve their semantic block boundaries.
  const html = $('body').html() || $.root().html() || '';
  return htmlToStructuredText(html);
}
