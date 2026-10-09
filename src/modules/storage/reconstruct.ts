import type { KnowledgeChunk } from './types.js';

export function reconstruct(chunks: KnowledgeChunk[]): string {
  if (chunks.every((chunk) => chunk.chunkingVersion === 3 || chunk.chunkingVersion === 4)) {
    return [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex).map((chunk) => chunk.content).join('');
  }
  let text = '';
  for (const chunk of [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex)) {
    // Legacy v1 used at most 120 characters of overlap. Searching beyond that
    // can falsely collapse repeated values in tables and benchmark lists.
    let overlap = Math.min(120, text.length, chunk.content.length);
    while (overlap && !text.endsWith(chunk.content.slice(0, overlap))) overlap--;
    text += (text && !overlap ? '\n\n' : '') + chunk.content.slice(overlap);
  }
  return text.trim();
}
