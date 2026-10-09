import express from 'express';
import cors from 'cors';
import { z } from 'zod';
import type { KnowledgeApi } from '../../core/contracts.js';
import type { SystemService } from '../../runtime/system/system.service.js';
import { ingestRouter } from './ingest.controller.js';
import { rssRouter } from './rss.controller.js';
import { analyticsRouter } from './analytics.controller.js';
import { mcpHttpRouter } from '../mcp/mcp.http.js';
import { requestLogging } from './request-logging.js';
import { errorHandler, notFound } from './error-handler.js';
import { sendResult } from './result.js';

export interface HttpServices {
  knowledge: KnowledgeApi;
  rss: Parameters<typeof rssRouter>[0];
  scheduler: Parameters<typeof rssRouter>[1];
  analytics: Parameters<typeof analyticsRouter>[0];
  system: Pick<SystemService, 'stats'>;
}

/** App construction is separate from listening and external-service startup. */
export function createHttpApp(services: HttpServices) {
  const app = express();
  app.use(requestLogging);
  app.use(cors({ exposedHeaders: ['X-Request-Id'] }));
  app.use('/mcp', (_req, res, next) => { res.locals.mcp = true; next(); });
  app.use(express.json({ limit: '5mb' }));
  app.get('/health', (_req, res) => sendResult(res, { ok: true }));
  app.use('/ingest', ingestRouter(services.knowledge));
  app.use('/rss', rssRouter(services.rss, services.scheduler));
  app.get('/system/stats', async (_req, res) => sendResult(res, await services.system.stats()));
  app.use('/analytics', analyticsRouter(services.analytics));
  app.use('/mcp', mcpHttpRouter(services.knowledge));
  app.post('/search', async (req, res) => {
    const body = z.object({ query: z.string().trim().min(1), limit: z.number().int().min(1).max(20).optional(), mode: z.enum(['balanced', 'exact', 'explore']).optional(), depth: z.enum(['snippet', 'context']).optional(), time: z.object({ from: z.string().optional(), to: z.string().optional(), preferRecent: z.boolean().optional() }).optional() }).parse(req.body);
    sendResult(res, { results: await services.knowledge.search(body) });
  });
  app.get('/documents/recent', async (req, res) => {
    const query = z.object({
      page: z.coerce.number().int().min(1).optional().default(1),
      pageSize: z.coerce.number().int().min(1).max(50).optional().default(10),
    }).parse(req.query);
    sendResult(res, await services.knowledge.recentPage(query.page, query.pageSize));
  });
  app.delete('/documents/:documentId', async (req, res) => {
    const documentId = z.string().trim().min(1).parse(req.params.documentId);
    sendResult(res, { documentId, deletedChunks: await services.knowledge.delete(documentId) });
  });
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
