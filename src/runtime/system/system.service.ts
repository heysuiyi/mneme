import type { ElasticsearchService } from '../../modules/storage/elasticsearch/elasticsearch.service.js';
import { Pool } from 'pg';
import { config } from '../config.js';
import { createLogger } from '../logging/logger.js';

// A bounded probe pool prevents a failing engine from hanging the dashboard.
const probe = new Pool({ connectionString: config.databaseUrl, max: 1, connectionTimeoutMillis: 5000,
  query_timeout: 5000, idleTimeoutMillis: 1000, allowExitOnIdle: true });
probe.on('error', error => createLogger('system').error('system.probe.failed', { error }));

export class SystemService {
  private cached?: { expiresAt: number; result: ReturnType<SystemService['collect']> };
  constructor(private readonly elasticsearch: Pick<ElasticsearchService, 'storageStats'>,
    private readonly checkPostgres: () => Promise<unknown> = () => probe.query('SELECT 1')) {}

  async stats() {
    if (!this.cached || this.cached.expiresAt <= Date.now()) {
      this.cached = { expiresAt: Date.now() + 5000, result: this.collect() };
    }
    return this.cached.result;
  }

  private async collect() {
    const [pg, es] = await Promise.allSettled([
      this.checkPostgres(),
      this.elasticsearch.storageStats(),
    ]);
    return {
      checkedAt: new Date().toISOString(),
      postgres: { status: pg.status === 'fulfilled' ? 'available' : 'unavailable' },
      elasticsearch: es.status === 'fulfilled'
        ? { status: 'available', index: config.index, ...es.value }
        : { status: 'unavailable', index: config.index, chunks: null, primaryStoreBytes: null, totalStoreBytes: null },
    };
  }
}
