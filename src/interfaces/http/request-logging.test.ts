import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { requestLogging, errorLogging } from './request-logging.js';
import { configureLogging, createLogger } from '../../runtime/logging/logger.js';
import { mcpHttpRouter } from '../mcp/mcp.http.js';

let server: Server | undefined;
afterEach(async () => {
  configureLogging({ level: 'info' });
  if (server) {
    const active = server;
    await new Promise<void>((resolve) => { active.close(() => resolve()); active.closeAllConnections(); });
    server = undefined;
  }
});

async function listen(app: express.Express) {
  server = await new Promise<Server>((resolve) => { const instance = app.listen(0, '127.0.0.1', () => resolve(instance)); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('HTTP logging integration', () => {
  it('logs route templates, parser failures and health filtering without sensitive input', async () => {
    const records: Record<string, unknown>[] = [];
    configureLogging({ level: 'info', sink: (line) => { records.push(JSON.parse(line)); } });
    const app = express();
    app.use(requestLogging, express.json({ limit: '100b' }));
    app.get('/health', (_req, res) => { res.json({ ok: true }); });
    app.get('/documents/:id', async (_req, res) => {
      await Promise.resolve();
      createLogger('service').info('service.read');
      res.json({ ok: true });
    });
    app.get('/fail', () => { throw new Error('database password secret'); });
    app.use(errorLogging);
    const base = await listen(app);
    const response = await fetch(`${base}/documents/private-document?token=secret`, { headers: { 'X-Request-Id': 'forged' } });
    const id = response.headers.get('x-request-id');
    expect(id).toBeTruthy();
    expect(id).not.toBe('forged');
    expect(records.filter((record) => record.requestId === id)).toHaveLength(2);
    expect(records.at(-1)).toMatchObject({ route: '/documents/:id', statusCode: 200 });
    await fetch(`${base}/health`);
    expect(records).toHaveLength(2);
    const malformed = await fetch(`${base}/unknown`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
    expect(malformed.status).toBe(400);
    const tooLarge = await fetch(`${base}/unknown`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: 'x'.repeat(200) }) });
    expect(tooLarge.status).toBe(413);
    const failure = await fetch(`${base}/fail`);
    expect(await failure.json()).toEqual({ code: 'INTERNAL_ERROR', message: '服务内部异常，请稍后重试', data: null, requestId: failure.headers.get('x-request-id') });
    expect(records.filter((record) => record.event === 'http.request.completed')).toHaveLength(4);
    expect(JSON.stringify(records)).not.toMatch(/secret|private-document|forged/);
  });

  it('associates MCP tool failures with their HTTP request even when SDK returns HTTP 200', async () => {
    const records: Record<string, unknown>[] = [];
    configureLogging({ level: 'info', sink: (line) => { records.push(JSON.parse(line)); } });
    const app = express();
    app.use(requestLogging, express.json());
    const services = {
      search: { search: async () => { throw new Error('upstream private failure'); } },
      documents: { recent: async () => [], get: async () => [] },
    } as unknown as Parameters<typeof mcpHttpRouter>[0];
    app.use('/mcp', mcpHttpRouter(services));
    app.use(errorLogging);
    const base = await listen(app);
    const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`));
    const client = new Client({ name: 'logging-test', version: '1.0.0' });
    try {
      await client.connect(transport);
      await client.callTool({ name: 'list_recent', arguments: {} });
      const result = await client.callTool({ name: 'search_knowledge', arguments: { query: 'private query' } });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain('服务内部异常');
      expect(JSON.stringify(result)).not.toContain('private');
      const failed = records.find((record) => record.event === 'mcp.tool.failed');
      expect(failed?.requestId).toBeTruthy();
      expect(records).toContainEqual(expect.objectContaining({ event: 'http.request.completed', requestId: failed!.requestId, statusCode: 200, route: '/mcp/' }));
      const completed = records.find((record) => record.event === 'mcp.tool.completed');
      expect(completed?.requestId).not.toBe(failed?.requestId);
      expect(JSON.stringify(records)).not.toMatch(/private/);
    } finally {
      await transport.terminateSession();
      await client.close();
    }
  });
});
