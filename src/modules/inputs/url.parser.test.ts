import { describe, expect, it } from 'vitest';
import { AppError } from '../../shared/errors.js';
import { htmlToStructuredText, parseHtml } from './url.parser.js';

describe('URL article extraction', () => {
  it('uses the Hugging Face article body without page chrome or recommendations', () => {
    const html = `<!doctype html><title>Article title</title><main>
      <a>Back to Articles</a><div class="blog-content prose"><h1>Article title</h1>
      <p>${'Useful article sentence. '.repeat(20)}</p><h2>Details</h2><p>${'Technical evidence. '.repeat(20)}</p>
      <div class="not-prose">Sign up or log in to comment</div></div>
      <section><h2>Related article</h2></section></main>`;
    const result = parseHtml(html, 'https://huggingface.co/blog/example');
    expect(result.extractionMethod).toBe('site-adapter');
    expect(result.content).toContain('## Details');
    expect(result.content).not.toMatch(/Back to Articles|Related article|Sign up/);
  });

  it('uses Readability for an unknown article site', () => {
    const html = `<html><head><title>Generic article</title></head><body><nav>Navigation</nav><article><h1>Generic article</h1><p>${'Substantial useful prose. '.repeat(30)}</p></article><footer>Footer</footer></body></html>`;
    const result = parseHtml(html, 'https://example.com/post');
    expect(result.extractionMethod).toBe('readability');
    expect(result.content).toContain('Substantial useful prose');
    expect(result.content).not.toContain('Navigation');
  });

  it('rejects title-only extraction instead of indexing it', () => {
    expect(() => parseHtml('<main><h1>Only a title</h1></main>', 'https://example.com/post')).toThrow(AppError);
  });

  it('preserves table headers and row relationships as Markdown', () => {
    const content = htmlToStructuredText('<table><tr><th>Model</th><th>Score</th></tr><tr><td>Inkling</td><td>88%</td></tr></table>');
    expect(content).toContain('| Model | Score |');
    expect(content).toContain('| --- | --- |');
    expect(content).toContain('| Inkling | 88% |');
  });
});
