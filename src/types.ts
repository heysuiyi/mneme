export type SourceType = 'text' | 'url' | 'file';

export interface KnowledgeChunk {
  id: string;
  documentId: string;
  chunkIndex: number;
  sourceType: SourceType;
  source: string;
  title?: string;
  url?: string;
  content: string;
  contentHash: string;
  createdAt: string;
  vector: number[];
}

export interface SearchResult {
  title?: string;
  content: string;
  source: string;
  url?: string;
  documentId: string;
  score: number;
}
