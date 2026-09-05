import { randomUUID } from 'node:crypto';
import { postgres } from '../postgres/postgres.service.js';

export type RssItemStatus = 'pending' | 'processing' | 'indexed_rss' | 'indexed_fulltext' | 'skipped' | 'failed';
export interface NewRssItem { guid: string; title?: string; url?: string; publishedAt?: Date; rawContent?: string; rawPayload?: unknown; }
export interface RssFeed { id: string; url: string; title?: string; enabled: boolean; etag?: string; lastModified?: string; }
export interface RssItem { id: string; feedId: string; guid: string; title?: string; url?: string; rawContent?: string; processingStatus: RssItemStatus; }

/** Persistence boundary for a future RSS fetcher and worker. It intentionally performs no parsing or ES writes. */
export class RssRepository {
  async upsertFeed(url: string, title?: string): Promise<string> {
    const id = randomUUID();
    const result = await postgres.query<{ id: string }>(
      `INSERT INTO rss_feeds (id, url, title) VALUES ($1, $2, $3)
       ON CONFLICT (url) DO UPDATE SET title = COALESCE(EXCLUDED.title, rss_feeds.title), updated_at = NOW()
       RETURNING id`, [id, url, title ?? null],
    );
    return result.rows[0].id;
  }

  async listFeeds(): Promise<RssFeed[]> {
    const result = await postgres.query<RssFeed>(`SELECT id, url, title, enabled, etag, last_modified AS "lastModified" FROM rss_feeds ORDER BY created_at DESC`);
    return result.rows;
  }

  async getFeed(id: string): Promise<RssFeed | undefined> {
    const result = await postgres.query<RssFeed>(`SELECT id, url, title, enabled, etag, last_modified AS "lastModified" FROM rss_feeds WHERE id = $1`, [id]);
    return result.rows[0];
  }

  async deleteFeed(id: string): Promise<boolean> {
    const result = await postgres.query('DELETE FROM rss_feeds WHERE id = $1', [id]);
    return (result.rowCount ?? 0) > 0;
  }

  async setFeedEnabled(id: string, enabled: boolean): Promise<boolean> {
    const result = await postgres.query(`UPDATE rss_feeds SET enabled = $2, updated_at = NOW() WHERE id = $1`, [id, enabled]);
    return (result.rowCount ?? 0) > 0;
  }

  async updateFetchResult(id: string, values: { title?: string; etag?: string | null; lastModified?: string | null; error?: string | null }): Promise<void> {
    await postgres.query(
      `UPDATE rss_feeds SET title = COALESCE($2, title), etag = COALESCE($3, etag), last_modified = COALESCE($4, last_modified),
       last_fetched_at = NOW(), last_error = $5, updated_at = NOW() WHERE id = $1`,
      [id, values.title ?? null, values.etag ?? null, values.lastModified ?? null, values.error ?? null],
    );
  }

  async upsertItem(feedId: string, item: NewRssItem): Promise<void> {
    await postgres.query(
      `INSERT INTO rss_items (id, feed_id, guid, title, url, published_at, raw_content, raw_payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (feed_id, guid) DO UPDATE SET
         title = EXCLUDED.title, url = EXCLUDED.url, published_at = EXCLUDED.published_at,
         raw_content = EXCLUDED.raw_content, raw_payload = EXCLUDED.raw_payload, updated_at = NOW()`,
      [randomUUID(), feedId, item.guid, item.title ?? null, item.url ?? null, item.publishedAt ?? null, item.rawContent ?? null, item.rawPayload ? JSON.stringify(item.rawPayload) : null],
    );
  }

  async claimPending(limit: number): Promise<RssItem[]> {
    const result = await postgres.query<RssItem>(
      `WITH candidates AS (
         SELECT id FROM rss_items WHERE processing_status = 'pending' ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED
       )
       UPDATE rss_items AS item SET processing_status = 'processing', updated_at = NOW()
       FROM candidates WHERE item.id = candidates.id
       RETURNING item.id, item.feed_id AS "feedId", item.guid, item.title, item.url, item.raw_content AS "rawContent", item.processing_status AS "processingStatus"`,
      [limit],
    );
    return result.rows;
  }

  async finishItem(id: string, status: Extract<RssItemStatus, 'indexed_rss' | 'indexed_fulltext' | 'skipped' | 'failed'>, documentId?: string, error?: string): Promise<void> {
    await postgres.query(
      `UPDATE rss_items SET processing_status = $2, document_id = $3, error_message = $4, processed_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [id, status, documentId ?? null, error ?? null],
    );
  }

  async resetFailed(id: string): Promise<boolean> {
    const result = await postgres.query(`UPDATE rss_items SET processing_status = 'pending', error_message = NULL, updated_at = NOW() WHERE id = $1 AND processing_status = 'failed'`, [id]);
    return (result.rowCount ?? 0) > 0;
  }
}
