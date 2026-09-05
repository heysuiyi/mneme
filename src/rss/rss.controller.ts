import { sendResult } from '../http/result.js';
import { AppError } from '../http/errors.js';
import { normalizedUrl } from '../ingest/ingest.service.js';
import { Router } from 'express';
import { z } from 'zod';
import type { RssService } from './rss.service.js';

const createFeedSchema = z.object({ url: z.string().url(), title: z.string().trim().min(1).optional() });
const limitSchema = z.object({ limit: z.number().int().min(1).max(50).optional() });
const enabledSchema = z.object({ enabled: z.boolean() });

export function rssRouter(rss: RssService): Router {
  const router = Router();
  router.param('id', (_req, _res, next, id: string) => {
    const parsed = z.object({ id: z.string().uuid() }).safeParse({ id });
    next(parsed.success ? undefined : parsed.error);
  });
  router.post('/feeds', async (req, res, next) => {
    try { const body = createFeedSchema.parse(req.body); sendResult(res, { id: await rss.addFeed(normalizedUrl(body.url), body.title) }, 201); } catch (error) { next(error); }
  });
  router.get('/feeds', async (_req, res, next) => { try { sendResult(res, { feeds: await rss.listFeeds() }); } catch (error) { next(error); } });
  router.delete('/feeds/:id', async (req, res, next) => {
    try { const deleted = await rss.deleteFeed(req.params.id); if (!deleted) throw new AppError('RSS_FEED_NOT_FOUND'); sendResult(res, { deleted }); } catch (error) { next(error); }
  });
  router.patch('/feeds/:id', async (req, res, next) => {
    try { const { enabled } = enabledSchema.parse(req.body); const updated = await rss.setFeedEnabled(req.params.id, enabled); if (!updated) throw new AppError('RSS_FEED_NOT_FOUND'); sendResult(res, { updated, enabled }); } catch (error) { next(error); }
  });
  router.post('/feeds/:id/sync', async (req, res, next) => {
    try { sendResult(res, await rss.syncFeed(req.params.id)); } catch (error) { next(error); }
  });
  router.post('/process', async (req, res, next) => {
    try { const body = limitSchema.parse(req.body ?? {}); sendResult(res, await rss.processPending(body.limit)); } catch (error) { next(error); }
  });
  router.post('/items/:id/retry', async (req, res, next) => {
    try { const reset = await rss.retryItem(req.params.id); if (!reset) throw new AppError('RSS_ITEM_NOT_RETRYABLE'); sendResult(res, { reset }); } catch (error) { next(error); }
  });
  return router;
}
