import { describe, expect, it, vi } from 'vitest';
import { DefaultProcessor } from './default-processor.js';

describe('default content processing', () => {
  it('preserves ordered heading/table content and embeds title context without publishing it as body', async () => {
    const embed = vi.fn(async (texts: string[]) => texts.map((_, index) => [index + 1]));
    const processor = new DefaultProcessor({ embed });
    const content = '# Results\n\n| Model | Score |\n| --- | --- |\n| A | 80% |';
    const result = await processor.process({ content, title: 'Report' });
    expect(result).toEqual({ chunkingVersion: 2, chunks: [{ index: 0, content, headingPath: ['Results'], vector: [1] }] });
    expect(embed).toHaveBeenCalledExactlyOnceWith([`Report\nResults\n\n${content}`], 'document');
  });

  it('previews using the production chunking path without generating vectors', () => {
    const embed = vi.fn();
    const processor = new DefaultProcessor({ embed });
    const pieces = processor.preview({ content: 'a'.repeat(2200) });
    expect(pieces.map((piece) => piece.index)).toEqual([0, 1, 2]);
    expect(pieces.every((piece) => piece.content.length <= 1000)).toBe(true);
    expect(embed).not.toHaveBeenCalled();
  });

  it('rejects partial embedding batches instead of producing a publishable result', async () => {
    const processor = new DefaultProcessor({ embed: async () => [[1]] });
    await expect(processor.process({ content: 'a'.repeat(2200) })).rejects.toMatchObject({ code: 'EMBEDDING_FAILED' });
  });
});
