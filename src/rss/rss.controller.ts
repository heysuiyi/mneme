import { Router } from 'express';
import { z } from 'zod';
import type { RssService } from './rss.service.js';

const createFeedSchema = z.object({ url: z.string().url(), title: z.string().trim().min(1).optional() });
const limitSchema = z.object({ limit: z.number().int().min(1).max(50).optional() });
const enabledSchema = z.object({ enabled: z.boolean() });

export function rssRouter(rss: RssService): Router {
  const router = Router();
  router.post('/feeds', async (req, res, next) => {
    try { const body = createFeedSchema.parse(req.body); res.status(201).json({ id: await rss.addFeed(body.url, body.title) }); } catch (error) { next(error); }
  });
  router.get('/feeds', async (_req, res, next) => { try { res.json({ feeds: await rss.listFeeds() }); } catch (error) { next(error); } });
  router.delete('/feeds/:id', async (req, res, next) => {
    try { const deleted = await rss.deleteFeed(req.params.id); res.status(deleted ? 200 : 404).json({ deleted }); } catch (error) { next(error); }
  });
  router.patch('/feeds/:id', async (req, res, next) => {
    try { const { enabled } = enabledSchema.parse(req.body); const updated = await rss.setFeedEnabled(req.params.id, enabled); res.status(updated ? 200 : 404).json({ updated, enabled }); } catch (error) { next(error); }
  });
  router.post('/feeds/:id/sync', async (req, res, next) => {
    try { res.json(await rss.syncFeed(req.params.id)); } catch (error) { next(error); }
  });
  router.post('/process', async (req, res, next) => {
    try { const body = limitSchema.parse(req.body ?? {}); res.json(await rss.processPending(body.limit)); } catch (error) { next(error); }
  });
  router.post('/items/:id/retry', async (req, res, next) => {
    try { const reset = await rss.retryItem(req.params.id); res.status(reset ? 200 : 404).json({ reset }); } catch (error) { next(error); }
  });
  return router;
}
