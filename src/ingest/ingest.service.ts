import { AppError } from '../http/errors.js';
import { createHash, randomUUID } from 'node:crypto';
import { chunkText } from './chunker.js';
import type { EmbeddingProvider } from '../embedding/embedding.service.js';
import { ElasticsearchService } from '../elasticsearch/elasticsearch.service.js';
import { DocumentsRepository } from '../documents/documents.repository.js';
import type { KnowledgeChunk, SourceType } from '../types.js';

export interface IngestInput { sourceType: SourceType; source: string; sourceKey?: string; content: string; title?: string; url?: string; documentId?: string; publishedAt?: string; updatedAt?: string; }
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
  constructor(private readonly embeddings: EmbeddingProvider, private readonly elasticsearch: ElasticsearchService, private readonly documents = new DocumentsRepository()) {}

  async ingest(input: IngestInput): Promise<IngestResult> {
    const content = normalize(input.content);
    if (!content) throw new AppError('CONTENT_EMPTY');
    const contentHash = sha256(content);
    const sourceKey = input.sourceKey ?? (input.sourceType === 'url' ? input.source : `generated:${input.documentId ?? randomUUID()}`);
    let documentId = input.documentId ?? (input.sourceType === 'url' ? sha256(sourceKey) : randomUUID());
    const previous = await this.documents.currentBySourceKey(sourceKey);
    if (previous) {
      documentId = previous.documentId;
      if (previous.contentHash === contentHash) {
        return { documentId, status: 'duplicate', chunks: 0 };
      }
    }
    const pieces = chunkText(content);
    const vectors = await this.embeddings.embed(pieces.map((piece) => piece.content), 'document');
    const ingestedAt = new Date().toISOString(); const version = (previous?.version ?? 0) + 1;
    const chunks: KnowledgeChunk[] = pieces.map((piece, index) => ({
      id: `${documentId}:${version}:${piece.index}`, documentId, version, chunkIndex: piece.index,
      sourceType: input.sourceType, source: input.source, title: input.title, url: input.url,
      content: piece.content, contentHash, createdAt: ingestedAt, ingestedAt, publishedAt: input.publishedAt, updatedAt: input.updatedAt, vector: vectors[index],
    }));
    await this.elasticsearch.indexChunks(chunks);
    await this.documents.publish({ documentId, version, sourceType: input.sourceType, sourceKey, canonicalUrl: input.url, title: input.title, publishedAt: input.publishedAt, updatedAt: input.updatedAt, ingestedAt, contentHash });
    return { documentId, status: 'indexed', chunks: chunks.length };
  }
}
