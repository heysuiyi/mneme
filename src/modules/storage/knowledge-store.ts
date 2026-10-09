import type { DocumentChunk, RecentDocumentsPage, KnowledgeInput, KnowledgeStore, ProcessedDocument, SaveResult, Processor } from '../../core/contracts.js';
import type { ChunkUpgradeTask } from './chunk-upgrade.repository.js';
import { reconstruct } from './reconstruct.js';
import { createLogger } from '../../runtime/logging/logger.js';
import { AppError } from '../../shared/errors.js';
import { sha256 } from '../../shared/hash.js';
import type { ElasticsearchService } from './elasticsearch/elasticsearch.service.js';
import type { KnowledgeChunk } from './types.js';
import type { DocumentsRepository } from './documents.repository.js';
import { withDocumentLock } from './document-lock.js';

const upgradeLogger = createLogger('documents.chunk-upgrade');

function publicChunk({ vector: _vector, ...chunk }: KnowledgeChunk): DocumentChunk { return chunk; }
export class PgEsKnowledgeStore implements KnowledgeStore {
  constructor(private readonly elasticsearch: ElasticsearchService, private readonly repository: DocumentsRepository) {}
  async save(input: KnowledgeInput, materialize: (resolved: KnowledgeInput) => Promise<ProcessedDocument>): Promise<SaveResult> {
    const content = input.content;
    if (!content) throw new AppError('CONTENT_EMPTY');
    const contentHash = sha256(content);
    const sourceKey = input.sourceKey;
    return withDocumentLock(`source:${sourceKey}`, async () => {
      const known = await this.repository.latestBySourceKey(sourceKey);
      const documentId = known?.documentId ?? input.documentId ?? sha256(sourceKey);
      return withDocumentLock(`document:${documentId}`, async () => {
        const previous = await this.repository.latest(documentId);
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
            await this.repository.updateMetadata(next);
          }
          return { documentId, status: 'duplicate', chunks: 0 };
        }
        const processed = await materialize({ ...input, title: metadata.title, url: metadata.canonicalUrl, publishedAt: metadata.publishedAt, updatedAt: metadata.updatedAt });
        const pieces = processed.chunks;
        if (!pieces.length || pieces.some((piece, index) => piece.index !== index || !piece.vector?.length)) throw new AppError('EMBEDDING_FAILED');
        const ingestedAt = new Date().toISOString();
        const version = (previous?.version ?? 0) + 1;
        // Remove only unpublished leftovers of this version before retrying with new content.
        await this.elasticsearch.deleteVersion(documentId, version);
        const chunks: KnowledgeChunk[] = pieces.map((piece) => ({
          id: `${documentId}:${version}:${processed.chunkingVersion}:${piece.index}`, documentId, version, chunkingVersion: processed.chunkingVersion, chunkIndex: piece.index,
          sourceType: input.sourceType, source: input.source, title: metadata.title, url: metadata.canonicalUrl,
          content: piece.content, headingPath: piece.headingPath, contentHash, createdAt: ingestedAt, ingestedAt,
          publishedAt: metadata.publishedAt, updatedAt: metadata.updatedAt, vector: piece.vector,
        }));
        await this.elasticsearch.indexChunks(chunks);
        await this.repository.publish({ documentId, version, sourceType: input.sourceType, sourceKey, ...metadata, ingestedAt, contentHash, activeChunkingVersion: processed.chunkingVersion, normalizedContent: content });
        return { documentId, status: 'indexed', chunks: chunks.length };
      });
    });
  }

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

  async upgradeChunks(task: ChunkUpgradeTask, processor: Processor): Promise<void> {
    const document = await this.repository.current(task.documentId);
    if (!document || document.version !== task.documentVersion || (document.activeChunkingVersion ?? 1) >= task.targetChunkingVersion) return;
    const sourceVersion = document.activeChunkingVersion ?? 1;
    const oldChunks = await this.elasticsearch.getDocument(task.documentId, task.documentVersion, sourceVersion);
    if (!oldChunks.length) throw new Error('No published chunks available for upgrade');
    const storedContent = await this.repository.content(task.documentId, task.documentVersion);
    const content = storedContent ?? reconstruct(oldChunks);
    if (storedContent && sha256(content) !== document.contentHash) throw new Error('Stored content hash does not match document');
    if (!storedContent) {
      const consistent = oldChunks.every((chunk, index) => chunk.chunkIndex === index && chunk.contentHash === document.contentHash);
      if (!consistent) throw new Error('Legacy chunks are incomplete or belong to different content');
      // v1 trimmed whitespace at chunk boundaries, so byte-for-byte reconstruction is
      // not always possible. Contiguous chunks carrying the authoritative hash are the
      // strongest available legacy source; persist the recovered body for future upgrades.
      if (sha256(content) !== document.contentHash) upgradeLogger.warn('chunk.upgrade.legacy.hash-drift', { documentId: task.documentId });
      await this.repository.saveContentIfMissing(task.documentId, task.documentVersion, content);
    }
    const processed = await processor.process({ content, title: document.title });
    if (processed.chunkingVersion !== task.targetChunkingVersion) throw new Error('Processor does not match requested chunking version');
    const pieces = processed.chunks;
    if (!pieces.length || pieces.some((piece, index) => piece.index !== index || !piece.vector?.length)) throw new Error('Incomplete processing result');
    const chunks: KnowledgeChunk[] = pieces.map((piece) => ({ ...oldChunks[0],
      id: `${task.documentId}:${task.documentVersion}:${task.targetChunkingVersion}:${piece.index}`,
      chunkingVersion: task.targetChunkingVersion, chunkIndex: piece.index, content: piece.content,
      headingPath: piece.headingPath, vector: piece.vector,
    }));
    await this.elasticsearch.indexChunks(chunks);
    await withDocumentLock(`document:${task.documentId}`, async () => {
      const latest = await this.repository.current(task.documentId);
      if (!latest || latest.version !== task.documentVersion || (latest.activeChunkingVersion ?? 1) !== sourceVersion) {
        await this.elasticsearch.deleteChunkingVersion(task.documentId, task.documentVersion, task.targetChunkingVersion);
        return;
      }
      if (!await this.repository.activateChunkingVersion(task.documentId, task.documentVersion, task.targetChunkingVersion)) throw new Error('Could not publish chunking version');
      try { await this.elasticsearch.deleteChunkingVersion(task.documentId, task.documentVersion, sourceVersion); }
      catch (error) { upgradeLogger.warn('chunk.upgrade.cleanup.failed', { documentId: task.documentId, error }); }
    });
  }
}
