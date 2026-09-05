import type { EmbeddingProvider } from '../embedding/embedding.service.js';
import { ElasticsearchService } from '../elasticsearch/elasticsearch.service.js';
import { config } from '../config.js';
import type { KnowledgeChunk, SearchResult } from '../types.js';

interface Scored { source: KnowledgeChunk; score: number; }
const normalise = (items: Scored[]) => { const max = Math.max(...items.map((x) => x.score), 0); return new Map(items.map((x) => [x.source.id, max ? x.score / max : 0])); };

export class SearchService {
  constructor(private readonly embeddings: EmbeddingProvider, private readonly elasticsearch: ElasticsearchService) {}

  async search(query: string, limit = 5): Promise<SearchResult[]> {
    const safeLimit = Math.max(1, Math.min(limit, 20));
    const [vector] = await this.embeddings.embed([query], 'query');
    const candidateSize = Math.max(safeLimit * 4, 20);
    const [bm25, knn] = await Promise.all([
      this.elasticsearch.client.search<KnowledgeChunk>({ index: config.index, size: candidateSize, query: { match: { content: { query } } } }),
      this.elasticsearch.client.search<KnowledgeChunk>({ index: config.index, size: candidateSize, knn: { field: 'vector', query_vector: vector, k: candidateSize, num_candidates: candidateSize * 5 } }),
    ]);
    const lexical = bm25.hits.hits.flatMap((hit) => hit._source ? [{ source: hit._source, score: hit._score ?? 0 }] : []);
    const semantic = knn.hits.hits.flatMap((hit) => hit._source ? [{ source: hit._source, score: hit._score ?? 0 }] : []);
    const lexicalScores = normalise(lexical); const semanticScores = normalise(semantic);
    const sources = new Map<string, KnowledgeChunk>();
    [...lexical, ...semantic].forEach(({ source }) => sources.set(source.id, source));
    return [...sources.values()].map((source) => ({ title: source.title, content: source.content, source: source.source, url: source.url, documentId: source.documentId, score: (lexicalScores.get(source.id) ?? 0) * .4 + (semanticScores.get(source.id) ?? 0) * .6 }))
      .sort((a, b) => b.score - a.score).slice(0, safeLimit);
  }
}
