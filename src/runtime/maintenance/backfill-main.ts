import { DocumentsRepository } from '../../modules/storage/documents.repository.js';
import { ElasticsearchService } from '../../modules/storage/elasticsearch/elasticsearch.service.js';
import { closePostgres } from '../../modules/storage/postgres/postgres.service.js';
import { backfillLegacyDocuments } from './backfill.js';
import { createLogger } from '../logging/logger.js';

const es = new ElasticsearchService();
try {
  await es.ensureIndex();
  await backfillLegacyDocuments(es, new DocumentsRepository());
} catch (error) {
  createLogger('documents.backfill').error('document.backfill.failed', { error });
  process.exitCode = 1;
} finally {
  await Promise.all([es.client.close(), closePostgres()]);
}
