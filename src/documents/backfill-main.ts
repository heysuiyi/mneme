import { ElasticsearchService } from '../elasticsearch/elasticsearch.service.js';
import { closePostgres } from '../postgres/postgres.service.js';
import { backfillLegacyDocuments } from './backfill.js';
import { createLogger } from '../logging/logger.js';

const es = new ElasticsearchService();
try {
  await es.ensureIndex();
  await backfillLegacyDocuments(es);
} catch (error) {
  createLogger('documents.backfill').error('document.backfill.failed', { error });
  process.exitCode = 1;
} finally {
  await Promise.all([es.client.close(), closePostgres()]);
}
