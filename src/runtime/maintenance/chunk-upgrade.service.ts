import type { Processor } from '../../core/contracts.js';
import type { PgEsKnowledgeStore } from '../../modules/storage/knowledge-store.js';
import { createLogger } from '../logging/logger.js';
import type { ChunkUpgradeRepository } from '../../modules/storage/chunk-upgrade.repository.js';

const logger = createLogger('documents.chunk-upgrade');

export class ChunkUpgradeService {
  private draining?: Promise<void>;
  private wakeRequested = false;
  constructor(private readonly processor: Processor, private readonly store: Pick<PgEsKnowledgeStore, 'upgradeChunks'>,
    private readonly tasks: ChunkUpgradeRepository) {}

  async start(): Promise<void> { await this.tasks.recover(); this.kick(); }

  request(documentId: string, documentVersion: number, observedChunkingVersion: number): void {
    if (observedChunkingVersion >= this.processor.chunkingVersion) return;
    void this.tasks.enqueue({ documentId, documentVersion, targetChunkingVersion: this.processor.chunkingVersion })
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
      try { await this.store.upgradeChunks(task, this.processor); await this.tasks.finish(task, 'completed'); }
      catch (error) {
        logger.error('chunk.upgrade.failed', { documentId: task.documentId, error });
        await this.tasks.finish(task, 'failed', error instanceof Error ? error.message : 'Unknown chunk upgrade error');
      }
    }
  }

}
