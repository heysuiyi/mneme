import * as cheerio from 'cheerio';

export interface ParsedUrl { title?: string; content: string; }

export async function parseUrl(url: string): Promise<ParsedUrl> {
  const response = await fetch(url, {
    redirect: 'follow',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/152 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });
  if (!response.ok) throw new Error(`Could not fetch URL (${response.status})`);
  const html = await response.text();
  const $ = cheerio.load(html);
  $('script, style, nav, footer, header, aside, noscript').remove();
  const title = $('title').first().text().trim() || undefined;
  const content = ($('article').first().text() || $('main').first().text() || $('body').text()).trim();
  if (!content) throw new Error('No readable content found at URL');
  return { title, content };
}
