export type SourceType = 'rss' | 'text' | 'url' | 'file';

export interface KnowledgeChunk {
  id: string;
  documentId: string;
  version: number;
  chunkingVersion?: number;
  chunkIndex: number;
  sourceType: SourceType;
  source: string;
  title?: string;
  url?: string;
  content: string;
  headingPath?: string[];
  contentHash: string;
  createdAt: string;
  publishedAt?: string;
  updatedAt?: string;
  ingestedAt: string;
  vector: number[];
}

export interface SearchResult {
  title?: string;
  headingPath?: string[];
  content: string;
  source: string;
  url?: string;
  documentId: string;
  version?: number;
  chunkingVersion?: number;
  score: number;
  publishedAt?: string | null;
  updatedAt?: string | null;
  ingestedAt?: string;
  truncated?: boolean;
}
