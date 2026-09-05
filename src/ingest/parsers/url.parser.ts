import * as cheerio from 'cheerio';

export interface ParsedUrl { title?: string; content: string; }

export async function parseUrl(url: string): Promise<ParsedUrl> {
  const response = await fetch(url, { headers: { 'User-Agent': 'Mneme/0.1 (+knowledge ingestion)' } });
  if (!response.ok) throw new Error(`Could not fetch URL (${response.status})`);
  const html = await response.text();
  const $ = cheerio.load(html);
  $('script, style, nav, footer, header, aside, noscript').remove();
  const title = $('title').first().text().trim() || undefined;
  const content = ($('article').first().text() || $('main').first().text() || $('body').text()).trim();
  if (!content) throw new Error('No readable content found at URL');
  return { title, content };
}
