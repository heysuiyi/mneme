import * as cheerio from 'cheerio';
import { htmlToStructuredText } from './url.parser.js';

export function hasUsableRssContent(content: string | undefined, kind: 'encoded' | 'content' | 'snippet' | undefined): boolean {
  // Snippets are descriptions, not article bodies. Undefined is a legacy row, so prefer
  // extracting its URL as well rather than preserving a possibly truncated old entry.
  if (kind === 'snippet' || kind === undefined) return false;
  if (content && isRssMetadataOnly(content)) return false;
  // Short RSS descriptions rarely contain enough context for semantic retrieval.
  return (content?.replace(/\s+/g, ' ').trim().length ?? 0) >= 160;
}

export function isRssMetadataOnly(content: string): boolean {
  const $ = cheerio.load(content);
  const text = $.root().text().replace(/\s+/g, ' ').trim();
  return text.length < 1000 && /^Article URL:.*Comments URL:.*Points:\s*\d+.*# Comments:\s*\d+$/i.test(text);
}

export function cleanRssContent(content: string): string {
  if (!/<[a-z][\s\S]*>/i.test(content)) return content.trim();
  const $ = cheerio.load(content);
  $('script,style,noscript,template,form,button,input,textarea,select').remove();
  $('p').filter((_, element) => /\bappeared first on\b/i.test($(element).text())).remove();
  // RSS bodies are fragments, not full web pages; preserve their semantic block boundaries.
  const html = $('body').html() || $.root().html() || '';
  return htmlToStructuredText(html);
}
