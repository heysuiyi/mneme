import { Readability } from '@mozilla/readability';
import * as cheerio from 'cheerio';
import { JSDOM } from 'jsdom';
import { AppError } from '../../shared/errors.js';

export interface ParsedUrl { title?: string; content: string; extractionMethod: 'site-adapter' | 'readability'; }

const REMOVE = [
  'script', 'style', 'nav', 'footer', 'header', 'aside', 'noscript', 'template',
  'svg', 'canvas', 'form', 'button', 'input', 'textarea', 'select', 'dialog',
  '[hidden]', '[aria-hidden="true"]', '[inert]', '[role="dialog"]',
].join(',');

type Candidate = { title?: string; html: string; extractionMethod: ParsedUrl['extractionMethod'] };

export async function parseUrl(url: string): Promise<ParsedUrl> {
  const response = await fetch(url, { redirect: 'follow', headers: requestHeaders() })
    .catch((cause: unknown) => { throw new AppError('URL_FETCH_FAILED', { cause }); });
  if (!response.ok) throw new AppError('URL_FETCH_FAILED');
  const html = await response.text().catch((cause: unknown) => { throw new AppError('URL_FETCH_FAILED', { cause }); });
  return parseHtml(html, response.url || url);
}

export function requestHeaders(): Record<string, string> {
  return {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/152 Safari/537.36',
    Accept: 'text/html,application/xhtml+xml',
    'Accept-Language': 'en-US,en;q=0.9',
  };
}

/** Extracts an article from already fetched HTML. Exported to keep parser fixtures deterministic. */
export function parseHtml(html: string, url: string): ParsedUrl {
  const candidates = [siteCandidate(html, url), readabilityCandidate(html, url)].filter((value): value is Candidate => Boolean(value));
  for (const candidate of candidates) {
    const content = htmlToStructuredText(candidate.html);
    if (isUsable(content, candidate.title)) return { title: candidate.title, content, extractionMethod: candidate.extractionMethod };
  }
  throw new AppError('URL_CONTENT_EMPTY');
}

function siteCandidate(html: string, url: string): Candidate | undefined {
  const parsed = new URL(url);
  if (parsed.hostname !== 'huggingface.co' || !parsed.pathname.startsWith('/blog/')) return undefined;
  const $ = cheerio.load(html);
  const root = $('.blog-content').first();
  if (!root.length) return undefined;
  root.find(`${REMOVE}, .not-prose`).remove();
  root.children().filter((_, element) => $(element).text().replace(/\s+/g, ' ').trim() === 'Back to Articles').remove();
  return { title: pageTitle($), html: root.html() ?? '', extractionMethod: 'site-adapter' };
}

function readabilityCandidate(html: string, url: string): Candidate | undefined {
  const dom = new JSDOM(html, { url });
  const article = new Readability(dom.window.document.cloneNode(true) as Document).parse();
  dom.window.close();
  if (!article?.content) return undefined;
  return { title: article.title || undefined, html: article.content, extractionMethod: 'readability' };
}

function pageTitle($: cheerio.CheerioAPI): string | undefined {
  return $('meta[property="og:title"]').attr('content')?.trim() || $('h1').first().text().trim() || $('title').first().text().trim() || undefined;
}

export function htmlToStructuredText(html: string): string {
  const $ = cheerio.load(`<main>${html}</main>`);
  const root = $('main').first();
  root.find(REMOVE).remove();
  root.find('table').each((_, table) => {
    const rows = $(table).find('tr').toArray().map((row) => $(row).find('th,td').toArray()
      .map((cell) => $(cell).text().replace(/\s+/g, ' ').trim().replaceAll('|', '\\|'))).filter((row) => row.some(Boolean));
    if (!rows.length) { $(table).remove(); return; }
    const width = Math.max(...rows.map((row) => row.length));
    const padded = rows.map((row) => [...row, ...Array<string>(width - row.length).fill('')]);
    const markdown = [padded[0], Array<string>(width).fill('---'), ...padded.slice(1)]
      .map((row) => `| ${row.join(' | ')} |`).join('\n');
    $(table).replaceWith(`\n\n${markdown}\n\n`);
  });
  root.find('pre').each((_, element) => { const text = $(element).text().trim(); $(element).replaceWith(`\n\n\`\`\`\n${text}\n\`\`\`\n\n`); });
  root.find('h1,h2,h3,h4,h5,h6').each((_, element) => {
    const level = Number(element.tagName.slice(1));
    $(element).replaceWith(`\n\n${'#'.repeat(level)} ${$(element).text().trim()}\n\n`);
  });
  root.find('li').each((_, element) => { $(element).prepend('- '); $(element).append('\n'); });
  root.find('p,blockquote,div,section,figure,figcaption,tr,table,ul,ol').each((_, element) => { $(element).append('\n\n'); });
  root.find('br').replaceWith('\n');
  return root.text().replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function isUsable(content: string, title?: string): boolean {
  if (content.length < 300) return false;
  const compact = content.replace(/\s+/g, ' ').trim();
  if (title && compact === title.replace(/\s+/g, ' ').trim()) return false;
  return !/Tap or paste here to upload|Sign up or log in to comment|Models mentioned in this article/i.test(content);
}
