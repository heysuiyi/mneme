import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHttpApp } from './app.js';
import { AppError, normalizeError } from './errors.js';
import { configureLogging } from '../../runtime/logging/logger.js';
import { prepareInput } from '../../modules/inputs/prepare.js';
import { RssService } from '../../modules/inputs/rss/rss.service.js';

const id = 'ce2844f9-9800-46ed-8050-f49a0888c811';
let server: Server;
let base: string;
const services = {
  system: { stats: vi.fn() },
  scheduler: { getStatus: vi.fn(), setEnabled: vi.fn(), trigger: vi.fn() },
  analytics: { overview: vi.fn(), trend: vi.fn(), runs: vi.fn() },
  knowledge: { ingest: vi.fn(), search: vi.fn(), delete: vi.fn(), recentPage: vi.fn(), get: vi.fn(), recent: vi.fn() },
  rss: {
    listItems: vi.fn(),
    addFeed: vi.fn(), listFeeds: vi.fn(), deleteFeed: vi.fn(), setFeedEnabled: vi.fn(),
    syncFeed: vi.fn(), processPending: vi.fn(), retryItem: vi.fn(),
  },
};

beforeEach(async () => {
  vi.resetAllMocks();
  configureLogging({ level: 'error', sink: () => {} });
  services.knowledge.ingest.mockResolvedValue({ documentId: id, status: 'indexed', chunks: 1 });
  services.knowledge.search.mockResolvedValue([]);
  services.knowledge.delete.mockResolvedValue(0);
  services.knowledge.recentPage.mockResolvedValue({ items: [], page: 1, pageSize: 10, total: 0 });
  services.rss.addFeed.mockResolvedValue(id);
  services.rss.listFeeds.mockResolvedValue([]);
  services.rss.deleteFeed.mockResolvedValue(true);
  services.rss.setFeedEnabled.mockResolvedValue(true);
  services.rss.syncFeed.mockResolvedValue({ fetched: 1, queued: 1, notModified: false });
  services.rss.processPending.mockResolvedValue({ claimed: 0, failed: 0 });
  services.rss.retryItem.mockResolvedValue(true);
  const app = createHttpApp(services as unknown as Parameters<typeof createHttpApp>[0]);
  server = await new Promise<Server>((resolve) => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  vi.unstubAllGlobals();
  configureLogging({ level: 'info' });
  await new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
});

async function request(path: string, method = 'GET', body?: unknown) {
  const response = await fetch(base + path, {
    method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const result = await response.json();
  expect(result.requestId).toBe(response.headers.get('X-Request-Id'));
  expect(result.requestId).toMatch(/^[\da-f-]{36}$/);
  expect(Object.keys(result).sort()).toEqual(['code', 'data', 'message', 'requestId']);
  return { response, result };
}

describe('REST Result contract', () => {
  it('provides system, item and scheduler management endpoints', async () => {
    services.system.stats.mockResolvedValue({ postgres: { status: 'available' } });
    expect((await request('/system/stats')).result.data.postgres.status).toBe('available');
    services.rss.listItems.mockResolvedValue({ items: [], total: 0, page: 1, limit: 5 });
    expect((await request('/rss/items?status=failed&limit=5')).result.data.limit).toBe(5);
    expect(services.rss.listItems).toHaveBeenCalledWith({ status: 'failed', page: 1, limit: 5 });
    services.scheduler.getStatus.mockReturnValue({ enabled: false, running: false });
    expect((await request('/rss/scheduler')).result.data.enabled).toBe(false);
    services.scheduler.setEnabled.mockResolvedValue({ enabled: true });
    expect((await request('/rss/scheduler', 'PATCH', { enabled: true })).result.data.enabled).toBe(true);
    services.scheduler.trigger.mockResolvedValue({ runId: id });
    expect((await request('/rss/scheduler/trigger', 'POST')).response.status).toBe(202);
    services.scheduler.trigger.mockRejectedValue(new AppError('RSS_SCHEDULER_RUNNING'));
    expect((await request('/rss/scheduler/trigger', 'POST')).response.status).toBe(409);
    for (const path of ['/rss/items?status=invalid', '/rss/items?limit=101', '/rss/items?page=0', '/rss/items?feedId=invalid']) {
      expect((await request(path)).response.status).toBe(400);
    }
    expect((await request('/rss/scheduler', 'PATCH', { enabled: 'false' })).response.status).toBe(400);
  });
  it('exposes analytics with defaults and rejects invalid chart/page parameters', async () => {
    services.analytics.overview.mockResolvedValue({ documents: 12 });
    services.analytics.trend.mockResolvedValue({ days: 30, items: [] });
    services.analytics.runs.mockResolvedValue({ page: 1, pageSize: 20, total: 0, items: [] });
    expect((await request('/analytics/overview')).result.data).toEqual({ documents: 12 });
    expect((await request('/analytics/trend')).result.data.days).toBe(30);
    expect(services.analytics.trend).toHaveBeenCalledWith(30);
    expect((await request('/analytics/runs')).result.data.total).toBe(0);
    expect(services.analytics.runs).toHaveBeenCalledWith(1, 20);
    for (const path of ['/analytics/trend?days=0', '/analytics/trend?days=367', '/analytics/trend?days=abc', '/analytics/runs?page=1.5', '/analytics/runs?pageSize=101']) {
      expect((await request(path)).response.status).toBe(400);
    }
  });
  it('wraps each JSON success endpoint exactly once, preserving status and payload', async () => {
    const cases: [string, string, unknown, number, unknown][] = [
      ['/health', 'GET', undefined, 200, { ok: true }],
      ['/ingest/text', 'POST', { content: '正文' }, 201, { documentId: id, status: 'indexed', chunks: 1 }],
      ['/search', 'POST', { query: '知识' }, 200, { results: [] }],
      ['/documents/recent', 'GET', undefined, 200, { items: [], page: 1, pageSize: 10, total: 0 }],
      [`/documents/${id}`, 'DELETE', undefined, 200, { documentId: id, deletedChunks: 0 }],
      ['/rss/feeds', 'POST', { url: 'https://example.com/rss' }, 201, { id }],
      ['/rss/feeds', 'GET', undefined, 200, { feeds: [] }],
      [`/rss/feeds/${id}`, 'PATCH', { enabled: false }, 200, { updated: true, enabled: false }],
      [`/rss/feeds/${id}`, 'DELETE', undefined, 200, { deleted: true }],
      [`/rss/feeds/${id}/sync`, 'POST', undefined, 200, { fetched: 1, queued: 1, notModified: false }],
      ['/rss/process', 'POST', undefined, 200, { claimed: 0, failed: 0 }],
      [`/rss/items/${id}/retry`, 'POST', undefined, 200, { reset: true }],
    ];
    for (const [path, method, body, status, data] of cases) {
      const { response, result } = await request(path, method, body);
      expect(response.status).toBe(status);
      expect(result).toMatchObject({ code: 'SUCCESS', message: '操作成功', data });
    }
  });

  it('returns recently ingested documents in pages', async () => {
    services.knowledge.recentPage.mockResolvedValueOnce({ items: [], page: 2, pageSize: 20, total: 31 });
    const { response, result } = await request('/documents/recent?page=2&pageSize=20');
    expect(response.status).toBe(200);
    expect(result.data).toEqual({ items: [], page: 2, pageSize: 20, total: 31 });
    expect(services.knowledge.recentPage).toHaveBeenCalledWith(2, 20);
    const invalid = await request('/documents/recent?page=0&pageSize=51');
    expect(invalid.response.status).toBe(400);
    expect(invalid.result.code).toBe('VALIDATION_ERROR');
  });

  it('classifies validation, missing resources, conflicts, upstream and unexpected failures', async () => {
    const invalid = await request('/search', 'POST', { query: ' ', limit: 100 });
    expect(invalid.response.status).toBe(400);
    expect(invalid.result).toMatchObject({ code: 'VALIDATION_ERROR', data: null });
    expect(invalid.result.message).toContain('搜索词');
    const badId = await request('/rss/feeds/not-a-uuid', 'DELETE');
    expect(badId.response.status).toBe(400);
    expect(services.rss.deleteFeed).not.toHaveBeenCalled();
    services.rss.deleteFeed.mockResolvedValue(false);
    expect((await request(`/rss/feeds/${id}`, 'DELETE')).result.code).toBe('RSS_FEED_NOT_FOUND');
    services.rss.setFeedEnabled.mockResolvedValue(false);
    expect((await request(`/rss/feeds/${id}`, 'PATCH', { enabled: true })).result.code).toBe('RSS_FEED_NOT_FOUND');
    services.rss.retryItem.mockResolvedValue(false);
    expect((await request(`/rss/items/${id}/retry`, 'POST')).result.code).toBe('RSS_ITEM_NOT_RETRYABLE');
    services.rss.syncFeed.mockRejectedValue(new AppError('RSS_FEED_DISABLED'));
    const disabled = await request(`/rss/feeds/${id}/sync`, 'POST');
    expect(disabled.response.status).toBe(409);
    expect(disabled.result.message).toContain('已停用');
    services.knowledge.search.mockRejectedValueOnce(new AppError('EMBEDDING_FAILED'));
    expect((await request('/search', 'POST', { query: 'q' })).response.status).toBe(502);
    services.knowledge.search.mockRejectedValueOnce(new Error('secret database password'));
    const unknown = await request('/search', 'POST', { query: 'q' });
    expect(unknown.response.status).toBe(500);
    expect(unknown.result.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(unknown.result)).not.toContain('secret');
    expect((await request('/missing')).response.status).toBe(404);
    expect((await request('/missing')).result.code).toBe('ROUTE_NOT_FOUND');
  });

  it('wraps malformed and oversized JSON without leaking submitted data', async () => {
    for (const [body, status, code] of [
      ['{"private-secret":', 400, 'INVALID_JSON'],
      [JSON.stringify({ content: 'a'.repeat(5 * 1024 * 1024) }), 413, 'PAYLOAD_TOO_LARGE'],
    ] as const) {
      const response = await fetch(base + '/ingest/text', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
      const result = await response.json();
      expect(response.status).toBe(status);
      expect(result).toMatchObject({ code, data: null, requestId: response.headers.get('X-Request-Id') });
      expect(JSON.stringify(result)).not.toContain('private-secret');
    }
  });

  it('handles successful uploads, missing files, unsupported types and multer errors', async () => {
    for (const [filename, field, size, code, status] of [
      ['notes.md', 'file', 10, 'SUCCESS', 201],
      ['notes.pdf', 'file', 10, 'FILE_TYPE_UNSUPPORTED', 400],
      ['notes.md', 'wrong', 10, 'FILE_UPLOAD_INVALID', 400],
      ['notes.txt', 'file', 5 * 1024 * 1024 + 1, 'PAYLOAD_TOO_LARGE', 413],
    ] as const) {
      const form = new FormData();
      form.append(field, new Blob(['a'.repeat(size)]), filename);
      const response = await fetch(base + '/ingest/file', { method: 'POST', body: form });
      const result = await response.json();
      expect(response.status).toBe(status);
      expect(result.code).toBe(code);
      expect(result.requestId).toBe(response.headers.get('X-Request-Id'));
    }
    expect((await request('/ingest/file', 'POST')).result.code).toBe('FILE_REQUIRED');
    const malformed = await fetch(base + '/ingest/file', { method: 'POST', headers: { 'Content-Type': 'multipart/form-data' }, body: 'broken' });
    expect((await malformed.json()).code).toBe('FILE_UPLOAD_INVALID');
  });

  it('keeps application-controlled MCP transport errors in JSON-RPC format', async () => {
    for (const [headers, status, code] of [
      [{}, 400, 'MCP_SESSION_REQUIRED'],
      [{ 'mcp-session-id': 'missing' }, 404, 'MCP_SESSION_NOT_FOUND'],
    ] as const) {
      const response = await fetch(base + '/mcp', { headers });
      const body = await response.json();
      expect(response.status).toBe(status);
      expect(body).toMatchObject({ jsonrpc: '2.0', id: null, error: { data: { code } } });
      expect(body).not.toHaveProperty('message');
    }
    const malformed = await fetch(base + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
    expect((await malformed.json()).error.code).toBe(-32700);
  });

  it('raises typed business errors at their source, before contacting dependencies', async () => {
    const ingest = services.knowledge;
    expect(() => prepareInput({ sourceType: 'text', source: 'manual', content: ' \n ' })).toThrowError(new AppError('CONTENT_EMPTY'));
    const getFeed = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce({ enabled: false });
    const rss = new RssService({ getFeed } as never, ingest);
    await expect(rss.syncFeed(id)).rejects.toMatchObject({ code: 'RSS_FEED_NOT_FOUND' });
    await expect(rss.syncFeed(id)).rejects.toMatchObject({ code: 'RSS_FEED_DISABLED' });
    expect((await request('/ingest/url', 'POST', { url: 'ftp://example.com/file' })).result.code).toBe('URL_INVALID');
    expect(normalizeError({ status: 400, message: 'secret' })).toMatchObject({ status: 500, code: 'INTERNAL_ERROR' });
  });

  it('wraps URL ingestion and classifies upstream failures without exposing source details', async () => {
    const localFetch = globalThis.fetch;
    let upstreamStatus = 200;
    const article = '可验证的完整文章正文。'.repeat(40);
    vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).startsWith(base)) return localFetch(input, init);
      return Promise.resolve(new Response(`<html><body><article>${article}</article></body></html>`, { status: upstreamStatus }));
    });
    const success = await request('/ingest/url', 'POST', { url: 'https://example.com/article#section' });
    expect(success.response.status).toBe(201);
    expect(success.result.code).toBe('SUCCESS');
    expect(services.knowledge.ingest).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://example.com/article', content: article }));
    upstreamStatus = 403;
    const failed = await request('/ingest/url', 'POST', { url: 'https://example.com/article?token=secret' });
    expect(failed.response.status).toBe(502);
    expect(failed.result.code).toBe('URL_FETCH_FAILED');
    expect(JSON.stringify(failed.result)).not.toContain('secret');
  });
});
