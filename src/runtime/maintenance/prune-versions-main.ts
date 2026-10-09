import { ElasticsearchService } from '../../modules/storage/elasticsearch/elasticsearch.service.js';
import { closePostgres, postgres } from '../../modules/storage/postgres/postgres.service.js';

const apply = process.argv.includes('--apply');
const es = new ElasticsearchService();
try {
  const rows = (await postgres.query<{ documentId: string; version: number }>(`
    SELECT document_id AS "documentId", version FROM documents WHERE NOT current ORDER BY document_id, version
  `)).rows;
  let deleted = 0;
  if (apply) {
    for (const row of rows) {
      await es.deleteVersion(row.documentId, row.version);
      deleted += 1;
    }
  }
  console.log(JSON.stringify({ event: 'versions.pruned', mode: apply ? 'apply' : 'dry-run', candidates: rows.length, deleted }));
} finally {
  await Promise.all([es.client.close(), closePostgres()]);
}
