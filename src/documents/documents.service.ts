import { ElasticsearchService } from '../elasticsearch/elasticsearch.service.js';
import type { KnowledgeChunk } from '../types.js';

export class DocumentsService {
  constructor(private readonly elasticsearch: ElasticsearchService) {}
  get(documentId: string): Promise<KnowledgeChunk[]> { return this.elasticsearch.getDocument(documentId); }
  delete(documentId: string): Promise<number> { return this.elasticsearch.deleteDocument(documentId); }
  recent(limit: number): Promise<KnowledgeChunk[]> { return this.elasticsearch.recent(limit); }
}
