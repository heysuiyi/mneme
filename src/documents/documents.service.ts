import { ElasticsearchService } from '../elasticsearch/elasticsearch.service.js';
import type { KnowledgeChunk } from '../types.js';
import { DocumentsRepository } from './documents.repository.js';

export class DocumentsService {
  constructor(private readonly elasticsearch: ElasticsearchService, private readonly repository = new DocumentsRepository()) {}
  async get(documentId: string, version?: number): Promise<KnowledgeChunk[]> {
    const selected = version === undefined ? await this.repository.current(documentId) : undefined;
    return this.elasticsearch.getDocument(documentId, version ?? selected?.version);
  }
  delete(documentId: string): Promise<number> { return this.elasticsearch.deleteDocument(documentId); }
  recent(limit: number): Promise<KnowledgeChunk[]> { return this.elasticsearch.recent(limit); }
}
