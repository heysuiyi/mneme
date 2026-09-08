import { describe, expect, it, vi } from 'vitest';
import { ChunkUpgradeService } from './chunk-upgrade.service.js';
import { sha256 } from '../ingest/ingest.service.js';
import type { KnowledgeChunk } from '../types.js';
import type { ElasticsearchService } from '../elasticsearch/elasticsearch.service.js';
import type { DocumentsRepository } from './documents.repository.js';
import type { ChunkUpgradeRepository, ChunkUpgradeTask } from './chunk-upgrade.repository.js';

describe('lazy chunk upgrades', () => {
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
    const service = new ChunkUpgradeService(embeddings, es as unknown as ElasticsearchService,
      documents as unknown as DocumentsRepository, tasks as unknown as ChunkUpgradeRepository);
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
    const service = new ChunkUpgradeService({ embed: vi.fn() }, es as unknown as ElasticsearchService,
      documents as unknown as DocumentsRepository, tasks as unknown as ChunkUpgradeRepository);
    await service.start();
    await vi.waitFor(() => expect(tasks.finish).toHaveBeenCalledWith(task, 'failed', 'Legacy chunks are incomplete or belong to different content'));
    expect(es.indexChunks).not.toHaveBeenCalled();
    expect(documents.activateChunkingVersion).not.toHaveBeenCalled();
  });
});
