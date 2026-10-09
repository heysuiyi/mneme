import { randomUUID } from 'node:crypto';
import type { KnowledgeInput } from '../../core/contracts.js';
import { AppError } from '../../shared/errors.js';

export type RawInput = Omit<KnowledgeInput, 'sourceKey'> & { sourceKey?: string };

export function normalize(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function normalizedUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new AppError('URL_INVALID');
    parsed.hash = '';
    return parsed.toString();
  } catch (cause) { throw new AppError('URL_INVALID', { cause }); }
}

/** Shared final input step, after source-specific body extraction. */
export function prepareInput(input: RawInput): KnowledgeInput {
  const content = normalize(input.content);
  if (!content) throw new AppError('CONTENT_EMPTY');
  const sourceKey = input.sourceKey ?? (input.sourceType === 'url'
    ? normalizedUrl(input.source)
    : `generated:${input.documentId ?? randomUUID()}`);
  return { ...input, content, sourceKey };
}
