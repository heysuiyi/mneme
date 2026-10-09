import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { KnowledgeReader } from '../../core/contracts.js';
import { createMcpServer } from './mcp.server.js';
import { AppError } from '../../shared/errors.js';

type Session = { transport: StreamableHTTPServerTransport };

/** Exposes the standard Streamable HTTP MCP transport at /mcp. */
export function mcpHttpRouter(knowledge: KnowledgeReader): Router {
  const router = Router();
  const sessions = new Map<string, Session>();
  router.post('/', async (req, res, next) => {
    try {
      const requestedSessionId = req.header('mcp-session-id');
      if (requestedSessionId) {
        const session = sessions.get(requestedSessionId);
        if (!session) throw new AppError('MCP_SESSION_NOT_FOUND');
        await session.transport.handleRequest(req, res, req.body);
        return;
      }
      const sessionId = randomUUID();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => sessionId });
      transport.onclose = () => sessions.delete(sessionId);
      sessions.set(sessionId, { transport });
      const server = createMcpServer(knowledge);
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) { next(error); }
  });
  router.get('/', async (req, res, next) => {
    try {
      const session = sessions.get(req.header('mcp-session-id') ?? '');
      if (!session) throw new AppError(req.header('mcp-session-id') ? 'MCP_SESSION_NOT_FOUND' : 'MCP_SESSION_REQUIRED');
      await session.transport.handleRequest(req, res);
    } catch (error) { next(error); }
  });
  router.delete('/', async (req, res, next) => {
    try {
      const sessionId = req.header('mcp-session-id') ?? '';
      const session = sessions.get(sessionId);
      if (!session) throw new AppError('MCP_SESSION_NOT_FOUND');
      await session.transport.handleRequest(req, res);
      sessions.delete(sessionId);
    } catch (error) { next(error); }
  });
  return router;
}
