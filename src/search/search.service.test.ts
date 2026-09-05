import { describe, expect, it } from 'vitest';
import { uniqueDocuments } from './search.service.js';

describe('uniqueDocuments', () => {
  it('keeps the highest ranked chunk and returns distinct documents', () => {
    const results = uniqueDocuments([
      { documentId: 'a', content: 'first chunk', source: 'a', score: .98 },
      { documentId: 'a', content: 'second chunk', source: 'a', score: .94 },
      { documentId: 'b', content: 'other document', source: 'b', score: .90 },
      { documentId: 'c', content: 'third document', source: 'c', score: .80 },
    ], 3);
    expect(results.map((result) => result.documentId)).toEqual(['a', 'b', 'c']);
    expect(results[0].content).toBe('first chunk');
  });
});
