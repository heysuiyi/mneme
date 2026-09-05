import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { createServices } from '../app.js';
import { normalizeError } from '../http/errors.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { observeMcpTool } from '../logging/operation.js';

type Services = ReturnType<typeof createServices>;

async function executeTool(tool: string, action: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try { return await observeMcpTool(tool, action); }
  catch (error) {
    const { code, message } = normalizeError(error);
    return { isError: true, content: [{ type: 'text', text: `${message}（${code}）` }] };
  }
}

export function createMcpServer(services: Services): McpServer {
  const server = new McpServer({ name: 'mneme', version: '0.1.0' });
  server.registerTool('search_knowledge', {
    title: 'Search knowledge', description: 'Search indexed knowledge with BM25 and semantic vector retrieval.',
    inputSchema: { query: z.string().min(1), limit: z.number().int().min(1).max(20).optional() },
  }, async ({ query, limit }) => executeTool('search_knowledge', async () => ({ content: [{ type: 'text' as const, text: JSON.stringify(await services.search.search(query, limit), null, 2) }] })));

  server.registerTool('get_document', {
    title: 'Get document', description: 'Retrieve all chunks of one document in source order.', inputSchema: { documentId: z.string().min(1) },
  }, async ({ documentId }) => executeTool('get_document', async () => ({ content: [{ type: 'text' as const, text: JSON.stringify(await services.documents.get(documentId), null, 2) }] })));

  server.registerTool('list_recent', {
    title: 'List recent documents', description: 'List recently ingested documents.', inputSchema: { limit: z.number().int().min(1).max(50).optional() },
  }, async ({ limit }) => executeTool('list_recent', async () => ({ content: [{ type: 'text' as const, text: JSON.stringify(await services.documents.recent(limit ?? 10), null, 2) }] })));
  return server;
}
