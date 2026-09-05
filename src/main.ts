import express from 'express';
import cors from 'cors';
import { ZodError, z } from 'zod';
import { config } from './config.js';
import { createServices } from './app.js';
import { ingestRouter } from './ingest/ingest.controller.js';
import { rssRouter } from './rss/rss.controller.js';
import { RssScheduler } from './rss/rss.scheduler.js';
import { mcpHttpRouter } from './mcp/mcp.http.js';

const services = createServices();
const app = express();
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
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = error instanceof Error ? error.message : 'Unexpected error';
  res.status(error instanceof ZodError ? 400 : 500).json({ error: message });
});

async function main(): Promise<void> {
  await services.elasticsearch.ensureIndex();
  app.listen(config.port, () => console.log(`Mneme API listening on :${config.port}`));
  new RssScheduler(services.rss).start();
}
main().catch((error) => { console.error(error); process.exit(1); });
