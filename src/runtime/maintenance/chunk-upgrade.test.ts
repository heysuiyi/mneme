import { describe, expect, it, vi } from 'vitest';
import { ChunkUpgradeService } from './chunk-upgrade.service.js';
import { sha256 } from '../../shared/hash.js';
import { DefaultProcessor } from '../../modules/processing/default-processor.js';
import { PgEsKnowledgeStore } from '../../modules/storage/knowledge-store.js';
import type { KnowledgeChunk } from '../../modules/storage/types.js';
import type { ElasticsearchService } from '../../modules/storage/elasticsearch/elasticsearch.service.js';
import type { DocumentsRepository } from '../../modules/storage/documents.repository.js';
import type { ChunkUpgradeRepository, ChunkUpgradeTask } from '../../modules/storage/chunk-upgrade.repository.js';
import type { Processor } from '../../core/contracts.js';

describe('lazy chunk upgrades', () => {
  it('uses the injected processor version and rejects stale publication after a concurrent content update', async () => {
    const task: ChunkUpgradeTask = { documentId: 'doc', documentVersion: 1, targetChunkingVersion: 7 };
    const document = { documentId: 'doc', version: 1, activeChunkingVersion: 1, title: 'Title', contentHash: sha256('body') };
    const documents = {
      current: vi.fn(async () => document), content: vi.fn(async () => 'body'), activateChunkingVersion: vi.fn(),
    };
    const es = {
      getDocument: vi.fn(async () => [{ documentId: 'doc', version: 1, chunkIndex: 0, content: 'body' }]),
      indexChunks: vi.fn(), deleteChunkingVersion: vi.fn(),
    };
    const processor: Processor = {
      chunkingVersion: 7,
      process: vi.fn(async () => {
        document.version = 2;
        return { chunkingVersion: 7, chunks: [{ index: 0, content: 'body', headingPath: [], vector: [1] }] };
      }),
    };
    const store = new PgEsKnowledgeStore(es as unknown as ElasticsearchService, documents as unknown as DocumentsRepository);
    const tasks = { enqueue: vi.fn(async () => {}) };
    // Enqueue is observable without starting a worker in this assertion.
    const service = new ChunkUpgradeService(processor, store, { ...tasks, claim: async () => undefined } as unknown as ChunkUpgradeRepository);
    service.request('doc', 1, 2);
    expect(tasks.enqueue).toHaveBeenCalledWith(task);
    await store.upgradeChunks(task, processor);
    expect(processor.process).toHaveBeenCalledWith({ content: 'body', title: 'Title' });
    expect(es.indexChunks).toHaveBeenCalledWith([expect.objectContaining({ id: 'doc:1:7:0', chunkingVersion: 7 })]);
    expect(documents.activateChunkingVersion).not.toHaveBeenCalled();
    expect(es.deleteChunkingVersion).toHaveBeenCalledWith('doc', 1, 7);
  });

  it('leaves the active chunking version intact when the shared processor fails', async () => {
    const documents = {
      current: vi.fn(async () => ({ documentId: 'doc', version: 1, activeChunkingVersion: 1, contentHash: sha256('body') })),
      content: vi.fn(async () => 'body'), activateChunkingVersion: vi.fn(),
    };
    const es = { getDocument: vi.fn(async () => [{ content: 'body' }]), indexChunks: vi.fn(), deleteChunkingVersion: vi.fn() };
    const store = new PgEsKnowledgeStore(es as unknown as ElasticsearchService, documents as unknown as DocumentsRepository);
    await expect(store.upgradeChunks({ documentId: 'doc', documentVersion: 1, targetChunkingVersion: 2 }, {
      chunkingVersion: 2, process: async () => { throw new Error('processor failed'); },
    })).rejects.toThrow('processor failed');
    expect(documents.activateChunkingVersion).not.toHaveBeenCalled();
    expect(es.indexChunks).not.toHaveBeenCalled();
    expect(es.deleteChunkingVersion).not.toHaveBeenCalled();
  });

  it('writes and verifies the whole document before publishing v2 and cleaning v1', async () => {
    const task: ChunkUpgradeTask = { documentId: 'doc', documentVersion: 1, targetChunkingVersion: 2 };
    const source: KnowledgeChunk = { id: 'doc:1:0', documentId: 'doc', version: 1, chunkIndex: 0,
      sourceType: 'text', source: 'source', content: 'First sentence. Second sentence.', contentHash: sha256('First sentence. Second sentence.'),
      createdAt: '', ingestedAt: '', vector: [1] };
    let claimed = false;
    const tasks = {
      recover: vi.fn(async () => {}), enqueue: vi.fn(async () => {}),
      claim: vi.fn(async () => claimed ? undefined : (claimed = true, task)), finish: vi.fn(async () => {}),
    };
    const document = { documentId: 'doc', version: 1, activeChunkingVersion: 1, contentHash: source.contentHash, title: 'Title' };
    const documents = {
      current: vi.fn(async () => document), content: vi.fn(async () => source.content), saveContentIfMissing: vi.fn(async () => {}),
      activateChunkingVersion: vi.fn(async () => { document.activeChunkingVersion = 2; return true; }),
    };
    const es = { getDocument: vi.fn(async () => [source]), indexChunks: vi.fn(async (_chunks: KnowledgeChunk[]) => {}), deleteChunkingVersion: vi.fn(async () => {}) };
    const embeddings = { embed: vi.fn(async (texts: string[]) => texts.map(() => [2])) };
    const service = new ChunkUpgradeService(new DefaultProcessor(embeddings), new PgEsKnowledgeStore(es as unknown as ElasticsearchService,
      documents as unknown as DocumentsRepository), tasks as unknown as ChunkUpgradeRepository);
    await service.start();
    await vi.waitFor(() => expect(tasks.finish).toHaveBeenCalledWith(task, 'completed'));
    expect(es.indexChunks.mock.calls[0]?.[0]?.[0]).toMatchObject({ id: 'doc:1:2:0', chunkingVersion: 2, headingPath: [] });
    expect(documents.activateChunkingVersion).toHaveBeenCalledAfter(es.indexChunks);
    expect(es.deleteChunkingVersion).toHaveBeenCalledWith('doc', 1, 1);
  });

  it('does not publish when legacy chunks are incomplete', async () => {
    const task: ChunkUpgradeTask = { documentId: 'doc', documentVersion: 1, targetChunkingVersion: 2 };
    let claimed = false;
    const tasks = { recover: vi.fn(async () => {}), enqueue: vi.fn(async () => {}), claim: vi.fn(async () => claimed ? undefined : (claimed = true, task)), finish: vi.fn(async () => {}) };
    const documents = { current: vi.fn(async () => ({ documentId: 'doc', version: 1, activeChunkingVersion: 1, contentHash: sha256('expected') })), content: vi.fn(async () => undefined), saveContentIfMissing: vi.fn(), activateChunkingVersion: vi.fn() };
    const es = { getDocument: vi.fn(async () => [{ documentId: 'doc', version: 1, chunkIndex: 1, content: 'different', contentHash: sha256('other') }]), indexChunks: vi.fn(), deleteChunkingVersion: vi.fn() };
    const service = new ChunkUpgradeService(new DefaultProcessor({ embed: vi.fn() }), new PgEsKnowledgeStore(es as unknown as ElasticsearchService,
      documents as unknown as DocumentsRepository), tasks as unknown as ChunkUpgradeRepository);
    await service.start();
    await vi.waitFor(() => expect(tasks.finish).toHaveBeenCalledWith(task, 'failed', 'Legacy chunks are incomplete or belong to different content'));
    expect(es.indexChunks).not.toHaveBeenCalled();
    expect(documents.activateChunkingVersion).not.toHaveBeenCalled();
  });
});
