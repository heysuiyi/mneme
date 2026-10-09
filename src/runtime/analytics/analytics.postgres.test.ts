import { afterAll, describe, expect, it, vi } from 'vitest';
import { AnalyticsService } from './analytics.service.js';
import { postgres } from '../../modules/storage/postgres/postgres.service.js';

// Opt in with MNEME_TEST_POSTGRES=true. Uses only SELECT/CTEs and session settings;
// fixtures shadow production table names without reading or modifying their data.
describe.skipIf(process.env.MNEME_TEST_POSTGRES !== 'true')('analytics PostgreSQL regression', () => {
  afterAll(async () => { await postgres.end(); });
  it('parses the production SQL and preserves UTC boundaries, counts and zero days', async () => {
    const client = await postgres.connect();
    const query = vi.spyOn(postgres, 'query');
    try {
      await client.query("SET statement_timeout='5s'");
      await client.query("SET TIME ZONE 'Asia/Shanghai'");
      query.mockImplementation((async (sql: string, values: unknown[]) => client.query(sql.replace('WITH days AS (', `WITH
        documents AS (
          SELECT ((NOW() AT TIME ZONE 'UTC')::date::timestamp AT TIME ZONE 'UTC') AS ingested_at
          UNION ALL SELECT ((NOW() AT TIME ZONE 'UTC')::date::timestamp AT TIME ZONE 'UTC') + interval '1 hour'
          UNION ALL SELECT ((NOW() AT TIME ZONE 'UTC')::date::timestamp AT TIME ZONE 'UTC') - interval '1 second'
        ), rss_items AS (
          SELECT ((NOW() AT TIME ZONE 'UTC')::date::timestamp AT TIME ZONE 'UTC') AS created_at
        ), days AS (`), values)) as typeof postgres.query);
      const service = new AnalyticsService();
      const seven = await service.trend(7);
      expect(seven.items).toHaveLength(7);
      expect(seven.items.slice(0, 5).every(row => row.publishedVersions === 0 && row.newRssItems === 0)).toBe(true);
      expect(seven.items[5]).toMatchObject({ publishedVersions: 1, newRssItems: 0 });
      expect(seven.items[6]).toMatchObject({ publishedVersions: 2, newRssItems: 1 });
      expect(seven.items.map(row => row.date)).toEqual(seven.items.map(row => row.date).sort());
      const one = await service.trend(1);
      expect(one.items).toEqual([seven.items[6]]);
      expect((await service.trend(366)).items).toHaveLength(366);
    } finally {
      query.mockRestore();
      await client.query('RESET TIME ZONE');
      client.release();
    }
  });
});
