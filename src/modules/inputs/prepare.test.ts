import { describe, expect, it } from 'vitest';
import { prepareInput } from './prepare.js';

describe('unified input preparation', () => {
  it('normalizes all source kinds using the same existing rules', () => {
    for (const sourceType of ['text', 'file', 'rss', 'future-adapter']) {
      const result = prepareInput({ sourceType, source: 'source', sourceKey: 'stable', content: '  First.  \r\n\r\n\r\nSecond.\r\n' });
      expect(result.content).toBe('First.\n\nSecond.');
      expect(result.sourceKey).toBe('stable');
    }
  });

  it('keeps URL identity stable while independent text and file submissions stay distinct', () => {
    const url = { sourceType: 'url', source: 'https://example.com/a#section', content: 'body' };
    expect(prepareInput(url).sourceKey).toBe(prepareInput({ ...url, source: 'https://example.com/a#other' }).sourceKey);
    for (const sourceType of ['text', 'file']) {
      const raw = { sourceType, source: 'same-name', content: 'body' };
      expect(prepareInput(raw).sourceKey).not.toBe(prepareInput(raw).sourceKey);
      expect(prepareInput({ ...raw, documentId: 'existing' }).sourceKey).toBe('generated:existing');
    }
  });

  it('rejects empty normalized content before dispatching to the core', () => {
    expect(() => prepareInput({ sourceType: 'text', source: 'manual', content: ' \r\n ' })).toThrow('正文内容不能为空');
  });
});
