import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { KnowledgeCore } from './knowledge.js';
import type { KnowledgeInput, KnowledgeStore, Processor, Retriever } from './contracts.js';

const input: KnowledgeInput = { sourceType: 'custom-adapter', source: 'source', sourceKey: 'custom:1', content: 'A complete paragraph.' };

function fixture() {
  const processor: Processor = { chunkingVersion: 2, process: vi.fn(async () => ({ chunkingVersion: 2, chunks: [] })) };
  const store: KnowledgeStore = {
    save: vi.fn(async () => ({ documentId: 'doc', status: 'duplicate' as const, chunks: 0 })),
    get: vi.fn(async () => []), recent: vi.fn(async () => []),
    recentPage: vi.fn(async (page, pageSize) => ({ items: [], page, pageSize, total: 0 })),
    delete: vi.fn(async () => 0),
  };
  const retriever: Retriever = { search: vi.fn(async () => []) };
  return { processor, store, retriever, core: new KnowledgeCore(processor, store, retriever) };
}

describe('knowledge core module boundary', () => {
  it('imports and constructs without a config file or service initialization', () => {
    const moduleUrl = new URL('./knowledge.ts', import.meta.url).href;
    const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
    const result = execFileSync(process.execPath, ['--import', loader, '--input-type=module', '-e',
      `const { KnowledgeCore } = await import(${JSON.stringify(moduleUrl)}); new KnowledgeCore({}, {}, {}); process.stdout.write('ready');`,
    ], { cwd: tmpdir(), encoding: 'utf8', timeout: 10000 });
    expect(result).toBe('ready');
  });

  it('lets storage skip processing and accepts a new source type without branching', async () => {
    const f = fixture();
    await expect(f.core.ingest(input)).resolves.toMatchObject({ status: 'duplicate' });
    expect(f.processor.process).not.toHaveBeenCalled();
    expect(f.store.save).toHaveBeenCalledWith(input, expect.any(Function));
  });

  it('passes resolved metadata to processing and propagates its failure', async () => {
    const f = fixture();
    const error = new Error('processor unavailable');
    vi.mocked(f.processor.process).mockRejectedValue(error);
    vi.mocked(f.store.save).mockImplementation(async (value, materialize) => {
      await materialize({ ...value, title: 'Previously stored title' });
      throw new Error('must not publish');
    });
    await expect(f.core.ingest(input)).rejects.toBe(error);
    expect(f.processor.process).toHaveBeenCalledExactlyOnceWith({ ...input, title: 'Previously stored title' });
  });

  it('uses retrieval and document operations without invoking processing', async () => {
    const f = fixture();
    const query = { query: 'ECONNRESET', mode: 'exact' as const, depth: 'context' as const };
    await f.core.search(query);
    await f.core.get('doc', 3);
    await f.core.recent();
    await f.core.recentPage(2, 10);
    await f.core.delete('doc');
    expect(f.retriever.search).toHaveBeenCalledExactlyOnceWith(query);
    expect(f.store.get).toHaveBeenCalledWith('doc', 3);
    expect(f.store.recent).toHaveBeenCalledWith(10);
    expect(f.store.recentPage).toHaveBeenCalledWith(2, 10);
    expect(f.store.delete).toHaveBeenCalledWith('doc');
    expect(f.processor.process).not.toHaveBeenCalled();
  });
});
