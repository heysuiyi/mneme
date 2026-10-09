import { postgres } from '../../modules/storage/postgres/postgres.service.js';
import { config } from '../config.js';

export interface RunRecorder {
  startRun(id: string): Promise<void>;
  finishRun(id: string, status: 'completed' | 'partial' | 'failed', durationMs: number, counters: Record<string, number>): Promise<void>;
}

export class AnalyticsService implements RunRecorder {
  schedulerStatus?: () => { enabled: boolean; intervalMinutes: number; batchSize: number };
  async overview() {
    const result = await postgres.query(`SELECT
      (SELECT count(*)::float8 FROM documents WHERE current AND NOT deleted) AS "documents",
      (SELECT count(*)::float8 FROM rss_feeds) AS "feeds",
      (SELECT count(*)::float8 FROM rss_feeds WHERE enabled) AS "enabledFeeds",
      (SELECT count(*)::float8 FROM rss_items) AS "rssItems",
      (SELECT coalesce(jsonb_object_agg(source_type, n), '{}'::jsonb) FROM
        (SELECT source_type, count(*)::float8 n FROM documents WHERE current AND NOT deleted GROUP BY source_type) s) AS "documentsBySource",
      (SELECT coalesce(jsonb_object_agg(processing_status, n), '{}'::jsonb) FROM
        (SELECT processing_status, count(*)::float8 n FROM rss_items GROUP BY processing_status) s) AS "itemsByStatus"`);
    const row = result.rows[0];
    return { ...row,
      documentsBySource: { rss: 0, url: 0, text: 0, file: 0, ...row.documentsBySource },
      itemsByStatus: { pending: 0, processing: 0, indexed_rss: 0, indexed_fulltext: 0, skipped: 0, failed: 0, ...row.itemsByStatus },
      scheduler: this.schedulerStatus?.() ?? { enabled: config.rssSchedulerEnabled, intervalMinutes: Math.max(config.rssSyncIntervalMinutes, 1), batchSize: config.rssProcessBatchSize },
    };
  }

  async trend(days: number) {
    const result = await postgres.query(`WITH days AS (
      SELECT (NOW() AT TIME ZONE 'UTC')::date - offset_days AS day
      FROM generate_series($1::int - 1, 0, -1) AS offsets(offset_days)
    ), versions AS (
      SELECT (ingested_at AT TIME ZONE 'UTC')::date AS day, count(*)::float8 AS n
      FROM documents WHERE ingested_at >= (((NOW() AT TIME ZONE 'UTC')::date - ($1::int - 1))::timestamp AT TIME ZONE 'UTC')
      GROUP BY 1
    ), items AS (
      SELECT (created_at AT TIME ZONE 'UTC')::date AS day, count(*)::float8 AS n
      FROM rss_items WHERE created_at >= (((NOW() AT TIME ZONE 'UTC')::date - ($1::int - 1))::timestamp AT TIME ZONE 'UTC')
      GROUP BY 1
    ) SELECT to_char(days.day, 'YYYY-MM-DD') AS date,
      coalesce(versions.n, 0) AS "publishedVersions", coalesce(items.n, 0) AS "newRssItems"
      FROM days LEFT JOIN versions USING(day) LEFT JOIN items USING(day) ORDER BY days.day`, [days]);
    return { timezone: 'UTC', days, items: result.rows };
  }

  async runs(page: number, pageSize: number) {
    // One statement keeps the page and total on the same database snapshot, including empty pages.
    const result = await postgres.query(`SELECT
      (SELECT count(*)::float8 FROM rss_scheduler_runs) AS total,
      coalesce((SELECT jsonb_agg(r ORDER BY r."startedAt" DESC, r.id DESC) FROM (
        SELECT id, started_at AS "startedAt", finished_at AS "finishedAt", duration_ms AS "durationMs", status, counters
        FROM rss_scheduler_runs ORDER BY started_at DESC, id DESC LIMIT $1 OFFSET $2
      ) r), '[]'::jsonb) AS items`, [pageSize, (page - 1) * pageSize]);
    return { ...result.rows[0], page, pageSize };
  }

  async recoverRuns(): Promise<void> {
    await postgres.query(`UPDATE rss_scheduler_runs SET status='interrupted' WHERE status='running'`);
  }
  async startRun(id: string): Promise<void> {
    await postgres.query(`INSERT INTO rss_scheduler_runs (id, status) VALUES ($1, 'running')`, [id]);
  }
  async finishRun(id: string, status: 'completed' | 'partial' | 'failed', durationMs: number, counters: Record<string, number>): Promise<void> {
    await postgres.query(`UPDATE rss_scheduler_runs SET finished_at=NOW(), duration_ms=$2, status=$3, counters=$4 WHERE id=$1`, [id, durationMs, status, JSON.stringify(counters)]);
  }
}
