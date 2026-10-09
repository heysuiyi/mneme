import { describe, expect, it } from 'vitest';
import { chunkText, isFlattenedNumericData } from './chunker.js';
import { normalize, normalizedUrl } from '../inputs/prepare.js';
import { sha256 } from '../../shared/hash.js';

describe('ingest primitives', () => {
  it('normalizes equivalent line endings and whitespace into the same hash', () => {
    expect(normalize('hello\r\n\r\nworld  \r\n')).toBe('hello\n\nworld');
    expect(sha256(normalize('hello\r\nworld'))).toBe(sha256(normalize('hello\nworld')));
  });

  it('removes URL fragments for stable URL document identity', () => {
    expect(normalizedUrl('https://example.com/a?x=1#section')).toBe('https://example.com/a?x=1');
  });

  it('splits long content into bounded, ordered chunks', () => {
    const chunks = chunkText('a'.repeat(2200), 1000, 100);
    expect(chunks).toHaveLength(3);
    expect(chunks.map((chunk) => chunk.index)).toEqual([0, 1, 2]);
    expect(chunks.every((chunk) => chunk.content.length <= 1000)).toBe(true);
  });

  it('keeps a short heading with following content and enforces the size after overlap', () => {
    const chunks = chunkText(`# Short heading\n\n${'a'.repeat(1400)}\n\n${'b'.repeat(950)}`, 1000, 120);
    expect(chunks[0].content).toContain('# Short heading');
    expect(chunks[0].content).toContain('a');
    expect(chunks[0].headingPath).toEqual(['Short heading']);
    expect(chunks.every((chunk) => chunk.content.length <= 1000)).toBe(true);
  });

  it('keeps a new heading with its following section and carries the heading path to later chunks', () => {
    const chunks = chunkText(`Intro.\n\n## What is watermarking?\n\n${'Sentence content. '.repeat(100)}`, 300, 40, 'AI Watermarking 101');
    expect(chunks[0].content).toBe('Intro.');
    expect(chunks[1].content).toContain('## What is watermarking?');
    expect(chunks[1].headingPath).toEqual(['What is watermarking?']);
    expect(chunks.slice(1).every((chunk) => chunk.embeddingText.startsWith('AI Watermarking 101\nWhat is watermarking?'))).toBe(true);
    expect(chunks.slice(1, -1).every((chunk) => /[.!?。！？；]$/.test(chunk.content))).toBe(true);
  });

  it('repeats table headers when a structured table spans chunks', () => {
    const rows = Array.from({ length: 30 }, (_, index) => `| model-${index} | ${index}% |`).join('\n');
    const chunks = chunkText(`## Benchmarks\n\n| Model | Score |\n| --- | --- |\n${rows}`, 180, 20);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.content.includes('| Model | Score |'))).toBe(true);
    expect(chunks.every((chunk) => chunk.headingPath[0] === 'Benchmarks')).toBe(true);
  });

  it('identifies flattened numeric data but keeps structured tables', () => {
    expect(isFlattenedNumericData(Array.from({ length: 20 }, (_, index) => `${index}%`).join('\n'))).toBe(true);
    expect(isFlattenedNumericData('| Model | Score |\n| --- | --- |\n| A | 80% |')).toBe(false);
  });

  it('does not emit a trailing fragment already contained in the previous overlap', () => {
    const chunks = chunkText('a'.repeat(1766), 1000, 120);
    expect(chunks.map((chunk) => chunk.content.length)).toEqual([1000, 886]);
  });
});
