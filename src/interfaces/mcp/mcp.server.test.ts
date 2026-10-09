import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { describe, expect, it, vi } from 'vitest';
import { createMcpServer } from './mcp.server.js';
import type { KnowledgeReader } from '../../core/contracts.js';
import { AppError } from '../../shared/errors.js';

describe('MCP knowledge interface', () => {
  it('routes all three tools through the reader contract and preserves tool errors', async () => {
    const knowledge: KnowledgeReader = {
      search: vi.fn(async () => [{ documentId: 'doc', source: 'source', content: 'evidence', score: 1 }]),
      get: vi.fn(async () => []), recent: vi.fn(async () => []),
    };
    const server = createMcpServer(knowledge);
    const client = new Client({ name: 'contract-test', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name)).toEqual(['search_knowledge', 'get_document', 'list_recent']);
      const query = { query: 'identifier', limit: 3, mode: 'exact', depth: 'context', time: { preferRecent: false } };
      const found = await client.callTool({ name: 'search_knowledge', arguments: query });
      expect(knowledge.search).toHaveBeenCalledWith(query);
      expect(found.content).toEqual([{ type: 'text', text: JSON.stringify([{ documentId: 'doc', source: 'source', content: 'evidence', score: 1 }], null, 2) }]);
      await client.callTool({ name: 'get_document', arguments: { documentId: 'doc', version: 2 } });
      expect(knowledge.get).toHaveBeenCalledWith('doc', 2);
      await client.callTool({ name: 'list_recent', arguments: {} });
      expect(knowledge.recent).toHaveBeenCalledWith(10);
      vi.mocked(knowledge.search).mockRejectedValueOnce(new AppError('EMBEDDING_FAILED'));
      const failed = await client.callTool({ name: 'search_knowledge', arguments: { query: 'q' } });
      expect(failed).toMatchObject({ isError: true, content: [{ type: 'text', text: '向量服务暂时不可用，请稍后重试（EMBEDDING_FAILED）' }] });
    } finally {
      await client.close();
      await server.close();
    }
  });
});
