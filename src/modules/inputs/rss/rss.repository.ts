import { randomUUID } from 'node:crypto';
import { postgres } from '../../storage/postgres/postgres.service.js';

export type RssItemStatus = 'pending' | 'processing' | 'indexed_rss' | 'indexed_fulltext' | 'skipped' | 'failed';
export type RssContentKind = 'encoded' | 'content' | 'snippet';
export interface NewRssItem { guid: string; sourceKey: string; inputHash: string; title?: string; url?: string; publishedAt?: Date; updatedAt?: Date; rawContent?: string; rawContentKind?: RssContentKind; rawPayload?: unknown; }
export interface RssFeed { id: string; url: string; title?: string; enabled: boolean; etag?: string; lastModified?: string; }
export interface RssItem { id: string; feedId: string; guid: string; sourceKey: string; inputHash: string; title?: string; url?: string; publishedAt?: string; updatedAt?: string; rawContent?: string; rawContentKind?: RssContentKind; processingStatus: RssItemStatus; }

/** Persistence boundary for a future RSS fetcher and worker. It intentionally performs no parsing or ES writes. */
export class RssRepository {
  async listItems(options: { status?: string; feedId?: string; page: number; limit: number }) {
    const result = await postgres.query(`WITH filtered AS (
      SELECT i.id, i.title, i.url, i.feed_id AS "feedId", f.title AS "feedTitle",
        i.processing_status AS status, i.processed_at AS "processedAt", i.updated_at AS "updatedAt",
        i.document_id AS "documentId", i.error_message AS "storedError"
      FROM rss_items i JOIN rss_feeds f ON f.id=i.feed_id
      WHERE ($1::text IS NULL OR i.processing_status=$1) AND ($2::uuid IS NULL OR i.feed_id=$2)
    ) SELECT (SELECT count(*)::float8 FROM filtered) AS total,
      coalesce((SELECT jsonb_agg(r ORDER BY r."updatedAt" DESC, r.id DESC) FROM (
        SELECT * FROM filtered ORDER BY "updatedAt" DESC, id DESC LIMIT $3 OFFSET $4
      ) r), '[]'::jsonb) AS items`, [options.status ?? null, options.feedId ?? null, options.limit, (options.page - 1) * options.limit]);
    return { ...result.rows[0], page: options.page, limit: options.limit };
  }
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

  async upsertItem(feedId: string, item: NewRssItem): Promise<boolean> {
    const result = await postgres.query(
      `INSERT INTO rss_items (id, feed_id, guid, source_key, input_hash, title, url, published_at, source_updated_at, raw_content, raw_content_kind, raw_payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (feed_id, guid) DO UPDATE SET
         source_key = EXCLUDED.source_key, title = EXCLUDED.title, url = EXCLUDED.url, published_at = EXCLUDED.published_at, source_updated_at = EXCLUDED.source_updated_at,
         raw_content = EXCLUDED.raw_content, raw_content_kind = EXCLUDED.raw_content_kind, raw_payload = EXCLUDED.raw_payload,
         processing_status = CASE WHEN rss_items.input_hash IS DISTINCT FROM EXCLUDED.input_hash THEN 'pending' ELSE rss_items.processing_status END,
         input_hash = EXCLUDED.input_hash, updated_at = NOW()
       RETURNING processing_status = 'pending' AS queued`,
      [randomUUID(), feedId, item.guid, item.sourceKey, item.inputHash, item.title ?? null, item.url ?? null, item.publishedAt ?? null, item.updatedAt ?? null, item.rawContent ?? null, item.rawContentKind ?? null, item.rawPayload ? JSON.stringify(item.rawPayload) : null],
    );
    return result.rows[0]?.queued ?? false;
  }

  async resolveItemGuid(feedId: string, guid: string, url?: string): Promise<string> {
    if (!url) return guid;
    const existing = await postgres.query<{ url?: string }>('SELECT url FROM rss_items WHERE feed_id=$1 AND guid=$2', [feedId, guid]);
    const previousUrl = existing.rows[0]?.url;
    return previousUrl && previousUrl !== url ? `${guid}#url:${url}` : guid;
  }

  async claimPending(limit: number): Promise<RssItem[]> {
    const result = await postgres.query<RssItem>(
      `WITH candidates AS (
         SELECT id FROM rss_items WHERE processing_status = 'pending' ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED
       )
       UPDATE rss_items AS item SET processing_status = 'processing', updated_at = NOW()
       FROM candidates WHERE item.id = candidates.id
       RETURNING item.id, item.feed_id AS "feedId", item.guid, item.source_key AS "sourceKey", item.input_hash AS "inputHash", item.title, item.url, item.published_at AS "publishedAt", item.source_updated_at AS "updatedAt", item.raw_content AS "rawContent", item.raw_content_kind AS "rawContentKind", item.processing_status AS "processingStatus"`,
      [limit],
    );
    return result.rows;
  }

  async finishItem(id: string, inputHash: string, status: Extract<RssItemStatus, 'indexed_rss' | 'indexed_fulltext' | 'skipped' | 'failed'>, documentId?: string, error?: string): Promise<void> {
    await postgres.query(
      `UPDATE rss_items SET processing_status = $3, document_id = $4, error_message = $5, processed_at = NOW(), updated_at = NOW() WHERE id = $1 AND input_hash = $2`,
      [id, inputHash, status, documentId ?? null, error ?? null],
    );
  }

  async recoverProcessing(): Promise<void> {
    await postgres.query("UPDATE rss_items SET processing_status='pending' WHERE processing_status='processing'");
  }

  async resetFailed(id: string): Promise<boolean> {
    const result = await postgres.query(`UPDATE rss_items SET processing_status = 'pending', error_message = NULL, updated_at = NOW() WHERE id = $1 AND processing_status = 'failed'`, [id]);
    return (result.rowCount ?? 0) > 0;
  }
}
