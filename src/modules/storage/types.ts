import type { DocumentChunk } from '../../core/contracts.js';

export type SourceType = string;
export interface KnowledgeChunk extends DocumentChunk { vector: number[]; }
