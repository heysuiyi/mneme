import type { KnowledgeApi, KnowledgeInput, KnowledgeStore, Processor, Retriever, SearchRequest } from './contracts.js';

/** Coordinates modules; content preparation belongs to the input adapter. */
export class KnowledgeCore implements KnowledgeApi {
  constructor(
    private readonly processor: Processor,
    private readonly store: KnowledgeStore,
    private readonly retriever: Retriever,
  ) {}

  ingest(input: KnowledgeInput) {
    return this.store.save(input, (resolved) => this.processor.process(resolved));
  }
  search(request: SearchRequest) { return this.retriever.search(request); }
  get(documentId: string, version?: number) { return this.store.get(documentId, version); }
  recent(limit = 10) { return this.store.recent(limit); }
  recentPage(page: number, pageSize: number) { return this.store.recentPage(page, pageSize); }
  delete(documentId: string) { return this.store.delete(documentId); }
}
