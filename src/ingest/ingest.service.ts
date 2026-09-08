import { withDocumentLock } from '../documents/document-lock.js';
import { AppError } from '../http/errors.js';
import { createHash, randomUUID } from 'node:crypto';
import { chunkText, CURRENT_CHUNKING_VERSION } from './chunker.js';
import type { EmbeddingProvider } from '../embedding/embedding.service.js';
import { ElasticsearchService } from '../elasticsearch/elasticsearch.service.js';
import { DocumentsRepository } from '../documents/documents.repository.js';
import type { KnowledgeChunk, SourceType } from '../types.js';

export interface IngestInput { sourceType: SourceType; source: string; sourceKey?: string; content: string; title?: string; url?: string; documentId?: string; publishedAt?: string; updatedAt?: string; force?: boolean; }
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
    const sourceKey = input.sourceKey ?? (input.sourceType === 'url' ? normalizedUrl(input.source) : `generated:${input.documentId ?? randomUUID()}`);
    return withDocumentLock(`source:${sourceKey}`, async () => {
      const known = await this.documents.latestBySourceKey(sourceKey);
      const documentId = known?.documentId ?? input.documentId ?? sha256(sourceKey);
      return withDocumentLock(`document:${documentId}`, async () => {
        const previous = await this.documents.latest(documentId);
        const metadata = {
          title: input.title ?? previous?.title, canonicalUrl: input.url ?? previous?.canonicalUrl,
          publishedAt: input.publishedAt ? new Date(input.publishedAt).toISOString() : previous?.publishedAt,
          updatedAt: input.updatedAt ? new Date(input.updatedAt).toISOString() : previous?.updatedAt,
        };
        if (!input.force && previous?.current && !previous.deleted && previous.contentHash === contentHash) {
          const changed = Object.entries(metadata).some(([key, value]) => value !== previous[key as keyof typeof previous]);
          if (changed) {
            const next = { ...previous, ...metadata };
            await this.elasticsearch.updateMetadata(next);
            await this.documents.updateMetadata(next);
          }
          return { documentId, status: 'duplicate', chunks: 0 };
        }
        const pieces = chunkText(content, undefined, undefined, metadata.title);
        const vectors = await this.embeddings.embed(pieces.map((piece) => piece.embeddingText), 'document');
        if (vectors.length !== pieces.length || vectors.some((v) => !v?.length)) throw new AppError('EMBEDDING_FAILED');
        const ingestedAt = new Date().toISOString();
        const version = (previous?.version ?? 0) + 1;
        // Remove only unpublished leftovers of this version before retrying with new content.
        await this.elasticsearch.deleteVersion(documentId, version);
        const chunks: KnowledgeChunk[] = pieces.map((piece, index) => ({
          id: `${documentId}:${version}:${CURRENT_CHUNKING_VERSION}:${piece.index}`, documentId, version, chunkingVersion: CURRENT_CHUNKING_VERSION, chunkIndex: piece.index,
          sourceType: input.sourceType, source: input.source, title: metadata.title, url: metadata.canonicalUrl,
          content: piece.content, headingPath: piece.headingPath, contentHash, createdAt: ingestedAt, ingestedAt,
          publishedAt: metadata.publishedAt, updatedAt: metadata.updatedAt, vector: vectors[index],
        }));
        await this.elasticsearch.indexChunks(chunks);
        await this.documents.publish({ documentId, version, sourceType: input.sourceType, sourceKey, ...metadata, ingestedAt, contentHash, activeChunkingVersion: CURRENT_CHUNKING_VERSION, normalizedContent: content });
        return { documentId, status: 'indexed', chunks: chunks.length };
      });
    });
  }
}
