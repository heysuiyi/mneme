import { postgres } from '../../storage/postgres/postgres.service.js';

export class SchedulerRepository {
  async loadEnabled(fallback: boolean): Promise<boolean> {
    await postgres.query('INSERT INTO rss_scheduler_settings (id, enabled) VALUES (true, $1) ON CONFLICT DO NOTHING', [fallback]);
    return (await postgres.query<{ enabled: boolean }>('SELECT enabled FROM rss_scheduler_settings WHERE id=true')).rows[0].enabled;
  }
  async saveEnabled(enabled: boolean): Promise<void> {
    await postgres.query('INSERT INTO rss_scheduler_settings (id, enabled) VALUES (true, $1) ON CONFLICT (id) DO UPDATE SET enabled=EXCLUDED.enabled', [enabled]);
  }
  async latestFinishedAt(): Promise<string | null> {
    const result = await postgres.query<{ finishedAt: Date | null }>('SELECT max(finished_at) AS "finishedAt" FROM rss_scheduler_runs');
    return result.rows[0].finishedAt?.toISOString() ?? null;
  }
}
