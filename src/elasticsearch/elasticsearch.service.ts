import { Client } from '@elastic/elasticsearch';
import { config } from '../config.js';
import type { KnowledgeChunk } from '../types.js';

export class ElasticsearchService {
  readonly client = new Client({
    node: config.elasticsearchNode,
    ...(config.elasticsearchUsername && config.elasticsearchPassword
      ? { auth: { username: config.elasticsearchUsername, password: config.elasticsearchPassword } }
      : {}),
  });

  async ensureIndex(): Promise<void> {
    const mappings = {
      properties: {
        id: { type: 'keyword' }, documentId: { type: 'keyword' }, version: { type: 'integer' }, chunkIndex: { type: 'integer' },
        sourceType: { type: 'keyword' }, source: { type: 'keyword' }, title: { type: 'text' }, url: { type: 'keyword' },
        content: { type: 'text' }, contentHash: { type: 'keyword' }, createdAt: { type: 'date' }, ingestedAt: { type: 'date' }, publishedAt: { type: 'date' }, updatedAt: { type: 'date' },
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
    return Number(result.deleted ?? 0);
  }

  async getDocument(documentId: string, version?: number): Promise<KnowledgeChunk[]> {
    const filter = version === undefined ? [{ term: { documentId } }] : [{ term: { documentId } }, { term: { version } }];
    const result = await this.client.search<KnowledgeChunk>({ index: config.index, size: 10000, query: { bool: { filter } }, sort: [{ chunkIndex: 'asc' }] });
    return result.hits.hits.flatMap((hit) => hit._source ? [hit._source] : []);
  }

  async recent(limit: number): Promise<KnowledgeChunk[]> {
    const result = await this.client.search<KnowledgeChunk>({ index: config.index, size: Math.min(limit * 20, 1000), query: { match_all: {} }, sort: [{ createdAt: 'desc' }, { chunkIndex: 'asc' }] });
    const documents = new Map<string, KnowledgeChunk>();
    for (const hit of result.hits.hits) if (hit._source && !documents.has(hit._source.documentId)) documents.set(hit._source.documentId, hit._source);
    return [...documents.values()].slice(0, limit);
  }
}
