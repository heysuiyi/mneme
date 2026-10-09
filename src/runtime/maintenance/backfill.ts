import type { ElasticsearchService } from '../../modules/storage/elasticsearch/elasticsearch.service.js';
import type { DocumentsRepository } from '../../modules/storage/documents.repository.js';
import { createLogger } from '../logging/logger.js';

/** Runs before HTTP/scheduler startup. Marker makes ES-written/PG-not-yet-published retries safe. */
export async function backfillLegacyDocuments(es: ElasticsearchService, repo: DocumentsRepository): Promise<void> {
  const seen = new Set<string>();
  const logger = createLogger('documents.backfill');
  for await (const page of es.scan({ bool: { should: [
    { bool: { must_not: [{ exists: { field: 'version' } }] } }, { term: { legacyMigration: true } },
  ], minimum_should_match: 1 } })) {
    for (const { source } of page) {
      const id = source.documentId;
      if (seen.has(id)) continue;
      seen.add(id);
      if (await repo.latest(id)) continue; // Includes deletion tombstones: never resurrect them.
      const rssMatch = /^rss:([0-9a-f-]{36}):([0-9a-f-]{36})$/i.exec(source.source);
      const rss = rssMatch ? await repo.legacyRss(rssMatch[2], id) : undefined;
      const sourceKey = rss?.sourceKey ?? (source.sourceType === 'url' ? source.url ?? source.source : `generated:${id}`);
      const record = { documentId: id, version: 1, sourceType: rss ? 'rss' as const : source.sourceType,
        sourceKey, canonicalUrl: rss?.url ?? source.url, title: source.title,
        publishedAt: rss?.publishedAt?.toISOString() ?? source.publishedAt,
        updatedAt: source.updatedAt, ingestedAt: source.ingestedAt ?? source.createdAt, contentHash: source.contentHash };
      for await (const chunks of es.scan({ term: { documentId: id } })) {
        // A versioned orphan needs explicit repair, not automatic promotion during migration.
        if (chunks.some(({ source: chunk }) => chunk.version && !chunk.legacyMigration)) throw new Error('Mixed legacy and unpublished document; repair required');
        await es.writeLegacy(chunks.map(({ id: chunkId, source: chunk }) => ({ id: chunkId, source: {
          ...chunk, version: 1, sourceType: record.sourceType, ingestedAt: record.ingestedAt,
          publishedAt: record.publishedAt, updatedAt: record.updatedAt, url: record.canonicalUrl,
        } })));
      }
      await repo.publish(record);
      logger.info('document.backfilled', { documentId: id });
    }
  }
}
