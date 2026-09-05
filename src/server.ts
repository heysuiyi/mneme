import express from 'express';
import cors from 'cors';
import { z } from 'zod';
import { config } from './config.js';
import { createServices } from './app.js';
import { ingestRouter } from './ingest/ingest.controller.js';
import { rssRouter } from './rss/rss.controller.js';
import { RssScheduler } from './rss/rss.scheduler.js';
import { mcpHttpRouter } from './mcp/mcp.http.js';
import { configureLogging, createLogger } from './logging/logger.js';
import { requestLogging, errorLogging } from './logging/http.js';

configureLogging({ level: config.logLevel });
const logger = createLogger('app');
const services = createServices();
const app = express();
app.use(requestLogging);
app.use(cors()); app.use(express.json({ limit: '5mb' }));
app.get('/health', (_req, res) => res.json({ ok: true }));
app.use('/ingest', ingestRouter(services.ingest));
app.use('/rss', rssRouter(services.rss));
app.use('/mcp', mcpHttpRouter(services));
app.post('/search', async (req, res, next) => {
  try { const body = z.object({ query: z.string().min(1), limit: z.number().int().min(1).max(20).optional() }).parse(req.body); res.json({ results: await services.search.search(body.query, body.limit) }); } catch (error) { next(error); }
});
app.delete('/documents/:documentId', async (req, res, next) => {
  try { res.json({ documentId: req.params.documentId, deletedChunks: await services.documents.delete(req.params.documentId) }); } catch (error) { next(error); }
});
app.use(errorLogging);

async function main(): Promise<void> {
  logger.info('app.starting');
  await services.elasticsearch.ensureIndex();
  await new Promise<void>((resolve, reject) => {
    app.listen(config.port, () => { logger.info('app.started', { port: config.port }); resolve(); }).once('error', reject);
  });
  new RssScheduler(services.rss).start();
}
await main();
