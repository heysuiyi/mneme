import type { EmbeddingProvider } from '../embedding/embedding.service.js';
import type { ElasticsearchService } from '../elasticsearch/elasticsearch.service.js';
import { chunkText, CURRENT_CHUNKING_VERSION } from '../ingest/chunker.js';
import { sha256 } from '../ingest/ingest.service.js';
import { createLogger } from '../logging/logger.js';
import type { KnowledgeChunk } from '../types.js';
import { ChunkUpgradeRepository, type ChunkUpgradeTask } from './chunk-upgrade.repository.js';
import { withDocumentLock } from './document-lock.js';
import type { DocumentsRepository } from './documents.repository.js';

const logger = createLogger('documents.chunk-upgrade');

export class ChunkUpgradeService {
  private draining?: Promise<void>;
  private wakeRequested = false;
  constructor(private readonly embeddings: EmbeddingProvider, private readonly elasticsearch: ElasticsearchService,
    private readonly documents: DocumentsRepository, private readonly tasks = new ChunkUpgradeRepository()) {}

  async start(): Promise<void> { await this.tasks.recover(); this.kick(); }

  request(documentId: string, documentVersion: number, observedChunkingVersion: number): void {
    if (observedChunkingVersion >= CURRENT_CHUNKING_VERSION) return;
    void this.tasks.enqueue({ documentId, documentVersion, targetChunkingVersion: CURRENT_CHUNKING_VERSION })
      .then(() => this.kick()).catch((error) => logger.error('chunk.upgrade.enqueue.failed', { documentId, error }));
  }

  private kick(): void {
    this.wakeRequested = true;
    if (this.draining) return;
    this.draining = (async () => {
      while (this.wakeRequested) { this.wakeRequested = false; await this.drain(); }
    })().catch((error) => logger.error('chunk.upgrade.worker.failed', { error })).finally(() => { this.draining = undefined; });
  }

  private async drain(): Promise<void> {
    for (let task = await this.tasks.claim(); task; task = await this.tasks.claim()) {
      try { await this.upgrade(task); await this.tasks.finish(task, 'completed'); }
      catch (error) {
        logger.error('chunk.upgrade.failed', { documentId: task.documentId, error });
        await this.tasks.finish(task, 'failed', error instanceof Error ? error.message : 'Unknown chunk upgrade error');
      }
    }
  }

  private async upgrade(task: ChunkUpgradeTask): Promise<void> {
    const document = await this.documents.current(task.documentId);
    if (!document || document.version !== task.documentVersion || (document.activeChunkingVersion ?? 1) >= task.targetChunkingVersion) return;
    const sourceVersion = document.activeChunkingVersion ?? 1;
    const oldChunks = await this.elasticsearch.getDocument(task.documentId, task.documentVersion, sourceVersion);
    if (!oldChunks.length) throw new Error('No published chunks available for upgrade');
    const storedContent = await this.documents.content(task.documentId, task.documentVersion);
    const content = storedContent ?? reconstruct(oldChunks);
    if (storedContent && sha256(content) !== document.contentHash) throw new Error('Stored content hash does not match document');
    if (!storedContent) {
      const consistent = oldChunks.every((chunk, index) => chunk.chunkIndex === index && chunk.contentHash === document.contentHash);
      if (!consistent) throw new Error('Legacy chunks are incomplete or belong to different content');
      // v1 trimmed whitespace at chunk boundaries, so byte-for-byte reconstruction is
      // not always possible. Contiguous chunks carrying the authoritative hash are the
      // strongest available legacy source; persist the recovered body for future upgrades.
      if (sha256(content) !== document.contentHash) logger.warn('chunk.upgrade.legacy.hash-drift', { documentId: task.documentId });
      await this.documents.saveContentIfMissing(task.documentId, task.documentVersion, content);
    }
    const pieces = chunkText(content, undefined, undefined, document.title);
    const vectors = await this.embeddings.embed(pieces.map((piece) => piece.embeddingText), 'document');
    if (vectors.length !== pieces.length || vectors.some((vector) => !vector?.length)) throw new Error('Incomplete embedding result');
    const chunks: KnowledgeChunk[] = pieces.map((piece, index) => ({ ...oldChunks[0],
      id: `${task.documentId}:${task.documentVersion}:${task.targetChunkingVersion}:${piece.index}`,
      chunkingVersion: task.targetChunkingVersion, chunkIndex: piece.index, content: piece.content,
      headingPath: piece.headingPath, vector: vectors[index],
    }));
    await this.elasticsearch.indexChunks(chunks);
    await withDocumentLock(`document:${task.documentId}`, async () => {
      const latest = await this.documents.current(task.documentId);
      if (!latest || latest.version !== task.documentVersion || (latest.activeChunkingVersion ?? 1) !== sourceVersion) {
        await this.elasticsearch.deleteChunkingVersion(task.documentId, task.documentVersion, task.targetChunkingVersion);
        return;
      }
      if (!await this.documents.activateChunkingVersion(task.documentId, task.documentVersion, task.targetChunkingVersion)) throw new Error('Could not publish chunking version');
      try { await this.elasticsearch.deleteChunkingVersion(task.documentId, task.documentVersion, sourceVersion); }
      catch (error) { logger.warn('chunk.upgrade.cleanup.failed', { documentId: task.documentId, error }); }
    });
  }
}

export function reconstruct(chunks: KnowledgeChunk[]): string {
  let text = '';
  for (const chunk of [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex)) {
    // Legacy v1 used at most 120 characters of overlap. Searching beyond that
    // can falsely collapse repeated values in tables and benchmark lists.
    let overlap = Math.min(120, text.length, chunk.content.length);
    while (overlap && !text.endsWith(chunk.content.slice(0, overlap))) overlap--;
    text += (text && !overlap ? '\n\n' : '') + chunk.content.slice(overlap);
  }
  return text.trim();
}
