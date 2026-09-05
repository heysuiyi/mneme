import { AppError } from '../http/errors.js';
import { createHash, randomUUID } from 'node:crypto';
import { chunkText } from './chunker.js';
import type { EmbeddingProvider } from '../embedding/embedding.service.js';
import { ElasticsearchService } from '../elasticsearch/elasticsearch.service.js';
import type { KnowledgeChunk, SourceType } from '../types.js';

export interface IngestInput { sourceType: SourceType; source: string; content: string; title?: string; url?: string; documentId?: string; }
export interface IngestResult { documentId: string; status: 'indexed' | 'duplicate'; chunks: number; }

export function normalize(text: string): string { return text.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(); }
export function sha256(value: string): string { return createHash('sha256').update(value).digest('hex'); }
export function normalizedUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new AppError('URL_INVALID');
    parsed.hash = '';
    return parsed.toString();
  } catch (cause) { throw new AppError('URL_INVALID', { cause }); }
}

export class IngestService {
  constructor(private readonly embeddings: EmbeddingProvider, private readonly elasticsearch: ElasticsearchService) {}

  async ingest(input: IngestInput): Promise<IngestResult> {
    const content = normalize(input.content);
    if (!content) throw new AppError('CONTENT_EMPTY');
    const contentHash = sha256(content);
    const documentId = input.documentId ?? randomUUID();
    // Check the URL's own prior revision first. A changed URL must never retain stale chunks.
    if (input.sourceType === 'url') {
      const previous = await this.elasticsearch.getDocument(documentId);
      if (previous.length > 0 && previous[0].contentHash === contentHash) {
        return { documentId, status: 'duplicate', chunks: 0 };
      }
      if (previous.length > 0) await this.elasticsearch.deleteDocument(documentId);
    }
    const duplicate = await this.elasticsearch.findByContentHash(contentHash);
    if (duplicate) return { documentId: duplicate.documentId, status: 'duplicate', chunks: 0 };

    const pieces = chunkText(content);
    const vectors = await this.embeddings.embed(pieces.map((piece) => piece.content), 'document');
    const createdAt = new Date().toISOString();
    const chunks: KnowledgeChunk[] = pieces.map((piece, index) => ({
      id: `${documentId}:${piece.index}`, documentId, chunkIndex: piece.index,
      sourceType: input.sourceType, source: input.source, title: input.title, url: input.url,
      content: piece.content, contentHash, createdAt, vector: vectors[index],
    }));
    await this.elasticsearch.indexChunks(chunks);
    return { documentId, status: 'indexed', chunks: chunks.length };
  }
}
