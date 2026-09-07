import express from 'express';
import cors from 'cors';
import { z } from 'zod';
import type { createServices } from '../app.js';
import { ingestRouter } from '../ingest/ingest.controller.js';
import { rssRouter } from '../rss/rss.controller.js';
import { analyticsRouter } from '../analytics/analytics.controller.js';
import { mcpHttpRouter } from '../mcp/mcp.http.js';
import { requestLogging } from '../logging/http.js';
import { errorHandler, notFound } from './error-handler.js';
import { sendResult } from './result.js';
import type { SearchMode } from '../search/search.service.js';

/** App construction is separate from listening and external-service startup. */
export function createHttpApp(services: ReturnType<typeof createServices>) {
  const app = express();
  app.use(requestLogging);
  app.use(cors({ exposedHeaders: ['X-Request-Id'] }));
  app.use('/mcp', (_req, res, next) => { res.locals.mcp = true; next(); });
  app.use(express.json({ limit: '5mb' }));
  app.get('/health', (_req, res) => sendResult(res, { ok: true }));
  app.use('/ingest', ingestRouter(services.ingest));
  app.use('/rss', rssRouter(services.rss, services.scheduler));
  app.get('/system/stats', async (_req, res) => sendResult(res, await services.system.stats()));
  app.use('/analytics', analyticsRouter(services.analytics));
  app.use('/mcp', mcpHttpRouter(services));
  app.post('/search', async (req, res) => {
    const body = z.object({ query: z.string().trim().min(1), limit: z.number().int().min(1).max(20).optional(), mode: z.enum(['balanced', 'exact', 'explore']).optional(), depth: z.enum(['snippet', 'context']).optional(), time: z.object({ from: z.string().optional(), to: z.string().optional(), preferRecent: z.boolean().optional() }).optional() }).parse(req.body);
    sendResult(res, { results: await services.search.search(body.query, body.limit, { mode: body.mode as SearchMode | undefined, depth: body.depth, time: body.time }) });
  });
  app.get('/documents/recent', async (req, res) => {
    const query = z.object({
      page: z.coerce.number().int().min(1).optional().default(1),
      pageSize: z.coerce.number().int().min(1).max(50).optional().default(10),
    }).parse(req.query);
    sendResult(res, await services.documents.recentPage(query.page, query.pageSize));
  });
  app.delete('/documents/:documentId', async (req, res) => {
    const documentId = z.string().trim().min(1).parse(req.params.documentId);
    sendResult(res, { documentId, deletedChunks: await services.documents.delete(documentId) });
  });
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
