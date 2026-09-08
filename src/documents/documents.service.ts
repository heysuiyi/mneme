import { ElasticsearchService } from '../elasticsearch/elasticsearch.service.js';
import type { KnowledgeChunk } from '../types.js';
import { DocumentsRepository } from './documents.repository.js';
import { withDocumentLock } from './document-lock.js';

export type DocumentChunk = Omit<KnowledgeChunk, 'vector'>;
export interface RecentDocumentsPage {
  items: DocumentChunk[];
  page: number;
  pageSize: number;
  total: number;
}
function publicChunk({ vector: _vector, ...chunk }: KnowledgeChunk): DocumentChunk { return chunk; }
export class DocumentsService {
  constructor(private readonly elasticsearch: ElasticsearchService, private readonly repository = new DocumentsRepository()) {}
  async get(documentId: string, version?: number): Promise<DocumentChunk[]> {
    const selected = version === undefined ? await this.repository.current(documentId) : await this.repository.published(documentId, version);
    if (!selected) return [];
    const chunks = await this.elasticsearch.getDocument(documentId, selected.version, selected.activeChunkingVersion ?? 1);
    // A concurrent deletion must not expose a removed version.
    if (!await this.repository.published(documentId, selected.version)) return [];
    return chunks.map(publicChunk);
  }
  async delete(documentId: string): Promise<number> {
    return withDocumentLock(`document:${documentId}`, async () => {
      await this.repository.remove(documentId);
      return this.elasticsearch.deleteDocument(documentId);
    });
  }
  async recent(limit: number): Promise<DocumentChunk[]> {
    const documents = await this.repository.recent(Math.max(1, Math.min(limit, 50)));
    const chunks = await Promise.all(documents.map(async (doc) => {
      const [chunk] = await this.elasticsearch.getWindow(doc.documentId, doc.version, 0, 0, doc.activeChunkingVersion ?? 1);
      return chunk && (await this.repository.current(doc.documentId))?.version === doc.version ? publicChunk(chunk) : undefined;
    }));
    return chunks.filter((chunk): chunk is DocumentChunk => Boolean(chunk));
  }
  async recentPage(page: number, pageSize: number): Promise<RecentDocumentsPage> {
    const safePage = Math.max(1, page);
    const safePageSize = Math.max(1, Math.min(pageSize, 50));
    const [documents, total] = await Promise.all([
      this.repository.recentPage((safePage - 1) * safePageSize, safePageSize),
      this.repository.countCurrent(),
    ]);
    const chunks = await Promise.all(documents.map(async (doc) => {
      const [chunk] = await this.elasticsearch.getWindow(doc.documentId, doc.version, 0, 0, doc.activeChunkingVersion ?? 1);
      return chunk && (await this.repository.current(doc.documentId))?.version === doc.version ? publicChunk(chunk) : undefined;
    }));
    return { items: chunks.filter((chunk): chunk is DocumentChunk => Boolean(chunk)), page: safePage, pageSize: safePageSize, total };
  }
}
