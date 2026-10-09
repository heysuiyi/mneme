import { describe, expect, it } from 'vitest';
import { reconstruct } from './reconstruct.js';
import type { KnowledgeChunk } from './types.js';

describe('source reconstruction', () => {
  it.each([3, 4])('retains exact whitespace and repeated values for v%s', (chunkingVersion) => {
    const chunks = ['  123', '123', '123\n '].map((content, chunkIndex) => ({ content, chunkIndex, chunkingVersion }) as KnowledgeChunk);
    expect(reconstruct(chunks.reverse())).toBe('  123123123\n ');
  });
  it('retains legacy overlap removal', () => {
    const chunks = ['head middle', 'middle tail'].map((content, chunkIndex) => ({ content, chunkIndex, chunkingVersion: 2 }) as KnowledgeChunk);
    expect(reconstruct(chunks)).toBe('head middle tail');
  });
});
