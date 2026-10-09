import type { estypes } from '@elastic/elasticsearch';
import type { DocumentVersion } from '../documents.repository.js';
import { Client } from '@elastic/elasticsearch';
import { config } from '../../../runtime/config.js';
import type { KnowledgeChunk } from '../types.js';

export class ElasticsearchService {
  async storageStats() {
    const result = await this.client.indices.stats({ index: config.index, metric: ['docs', 'store'] }, { requestTimeout: 5000, maxRetries: 0 });
    if (result._shards.failed > 0) throw new Error('Incomplete index statistics');
    return { chunks: result._all.primaries?.docs?.count ?? null,
      primaryStoreBytes: result._all.primaries?.store?.size_in_bytes ?? null,
      totalStoreBytes: result._all.total?.store?.size_in_bytes ?? null };
  }
  readonly client = new Client({
    node: config.elasticsearchNode,
    ...(config.elasticsearchUsername && config.elasticsearchPassword
      ? { auth: { username: config.elasticsearchUsername, password: config.elasticsearchPassword } }
      : {}),
  });

  async ensureIndex(): Promise<void> {
    const mappings = {
      properties: {
        legacyMigration: { type: 'boolean' }, id: { type: 'keyword' }, documentId: { type: 'keyword' }, version: { type: 'integer' }, chunkingVersion: { type: 'integer' }, chunkIndex: { type: 'integer' },
        sourceType: { type: 'keyword' }, source: { type: 'keyword' }, title: { type: 'text' }, url: { type: 'keyword' },
        content: { type: 'text' }, headingPath: { type: 'keyword' }, contentHash: { type: 'keyword' }, createdAt: { type: 'date' }, ingestedAt: { type: 'date' }, publishedAt: { type: 'date' }, updatedAt: { type: 'date' },
        vector: { type: 'dense_vector', dims: config.embeddingDimensions, index: true, similarity: 'cosine' },
      },
    } as const;
    if (await this.client.indices.exists({ index: config.index })) {
      await this.client.indices.putMapping({ index: config.index, ...mappings });
      return;
    }
    await this.client.indices.create({
      index: config.index,
      mappings,
    });
  }

  async findByContentHash(contentHash: string): Promise<KnowledgeChunk | undefined> {
    const result = await this.client.search<KnowledgeChunk>({ index: config.index, size: 1, query: { term: { contentHash } } });
    return result.hits.hits[0]?._source;
  }

  async indexChunks(chunks: KnowledgeChunk[]): Promise<void> {
    if (!chunks.length) return;
    const operations = chunks.flatMap((chunk) => [{ index: { _index: config.index, _id: chunk.id } }, chunk]);
    const result = await this.client.bulk({ operations, refresh: 'wait_for' });
    if (result.errors) throw new Error('Elasticsearch bulk indexing failed');
  }

  async deleteDocument(documentId: string): Promise<number> {
    const result = await this.client.deleteByQuery({ index: config.index, query: { term: { documentId } }, refresh: true });
    if (result.failures?.length) throw new Error('Could not delete document chunks');
    return Number(result.deleted ?? 0);
  }

  async getDocument(documentId: string, version?: number, chunkingVersion?: number): Promise<KnowledgeChunk[]> {
    const filter: object[] = version === undefined ? [{ term: { documentId } }] : [{ term: { documentId } }, { term: { version } }];
    const query = chunkingVersion === undefined ? { bool: { filter } } : chunkingVersionFilter(filter, chunkingVersion);
    const result = await this.client.search<KnowledgeChunk>({ index: config.index, size: 10000, query, sort: [{ chunkIndex: 'asc' }] });
    return result.hits.hits.flatMap((hit) => hit._source ? [hit._source] : []);
  }

  async getWindow(documentId: string, version: number, from: number, to: number, chunkingVersion?: number): Promise<KnowledgeChunk[]> {
    const filter: object[] = [{ term: { documentId } }, { term: { version } }, { range: { chunkIndex: { gte: from, lte: to } } }];
    const result = await this.client.search<KnowledgeChunk>({ index: config.index, size: to - from + 1,
      query: chunkingVersion === undefined ? { bool: { filter } } : chunkingVersionFilter(filter, chunkingVersion),
      sort: [{ chunkIndex: 'asc' }], _source: { excludes: ['vector'] },
    });
    return result.hits.hits.flatMap((hit) => hit._source ? [hit._source] : []);
  }

  async deleteVersion(documentId: string, version: number): Promise<void> {
    const result = await this.client.deleteByQuery({ index: config.index, refresh: true,
      query: { bool: { filter: [{ term: { documentId } }, { term: { version } }] } },
    });
    if (result.failures?.length) throw new Error('Could not clean unpublished chunks');
  }

  async deleteChunkingVersion(documentId: string, version: number, chunkingVersion: number): Promise<void> {
    const result = await this.client.deleteByQuery({ index: config.index, refresh: true,
      query: chunkingVersionFilter([{ term: { documentId } }, { term: { version } }], chunkingVersion),
    });
    if (result.failures?.length) throw new Error('Could not delete old document chunks');
  }

  async updateMetadata(row: DocumentVersion): Promise<void> {
    const result = await this.client.updateByQuery({ index: config.index, refresh: true,
      query: { bool: { filter: [{ term: { documentId: row.documentId } }, { term: { version: row.version } }] } },
      script: { lang: 'painless', source: 'ctx._source.title=params.title; ctx._source.url=params.url; ctx._source.publishedAt=params.publishedAt; ctx._source.updatedAt=params.updatedAt;',
        params: { title: row.title ?? null, url: row.canonicalUrl ?? null, publishedAt: row.publishedAt ?? null, updatedAt: row.updatedAt ?? null } },
    });
    if (result.failures?.length || result.version_conflicts) throw new Error('Could not update document metadata');
  }

  async *scan(query: estypes.QueryDslQueryContainer): AsyncGenerator<Array<{ id: string; source: KnowledgeChunk & { legacyMigration?: boolean } }>> {
    let scrollId: string | undefined;
    try {
      let page = await this.client.search<KnowledgeChunk & { legacyMigration?: boolean }>({ index: config.index, size: 500, scroll: '10m', sort: ['_doc'], query });
      while (true) {
        scrollId = page._scroll_id;
        if (!page.hits.hits.length) break;
        yield page.hits.hits.flatMap((hit) => hit._source && hit._id ? [{ id: hit._id, source: hit._source }] : []);
        if (!scrollId) break;
        page = await this.client.scroll<KnowledgeChunk & { legacyMigration?: boolean }>({ scroll_id: scrollId, scroll: '10m' });
      }
    } finally { if (scrollId) await this.client.clearScroll({ scroll_id: scrollId }); }
  }

  async writeLegacy(chunks: Array<{ id: string; source: KnowledgeChunk }>): Promise<void> {
    const result = await this.client.bulk({ refresh: 'wait_for', operations: chunks.flatMap(({ id, source }) => [
      { index: { _index: config.index, _id: id } }, { ...source, legacyMigration: true },
    ]) });
    if (result.errors) throw new Error('Legacy chunk backfill failed');
  }
}

function chunkingVersionFilter(filter: object[], chunkingVersion: number) {
  const selected = chunkingVersion === 1
    ? { bool: { should: [{ term: { chunkingVersion: 1 } }, { bool: { must_not: [{ exists: { field: 'chunkingVersion' } }] } }], minimum_should_match: 1 } }
    : { term: { chunkingVersion } };
  return { bool: { filter: [...filter, selected] } };
}
