import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createServices } from '../app.js';

const services = createServices();
const server = new McpServer({ name: 'mneme', version: '0.1.0' });

server.registerTool('search_knowledge', {
  title: 'Search knowledge', description: 'Search indexed knowledge with BM25 and semantic vector retrieval.',
  inputSchema: { query: z.string().min(1), limit: z.number().int().min(1).max(20).optional() },
}, async ({ query, limit }) => ({ content: [{ type: 'text', text: JSON.stringify(await services.search.search(query, limit), null, 2) }] }));

server.registerTool('get_document', {
  title: 'Get document', description: 'Retrieve all chunks of one document in source order.', inputSchema: { documentId: z.string().min(1) },
}, async ({ documentId }) => ({ content: [{ type: 'text', text: JSON.stringify(await services.documents.get(documentId), null, 2) }] }));

server.registerTool('list_recent', {
  title: 'List recent documents', description: 'List recently ingested documents.', inputSchema: { limit: z.number().int().min(1).max(50).optional() },
}, async ({ limit }) => ({ content: [{ type: 'text', text: JSON.stringify(await services.documents.recent(limit ?? 10), null, 2) }] }));

async function main(): Promise<void> { await services.elasticsearch.ensureIndex(); await server.connect(new StdioServerTransport()); }
main().catch((error) => { console.error(error); process.exit(1); });
