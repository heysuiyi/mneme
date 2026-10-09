import { sendResult } from './result.js';
import { AppError } from '../../shared/errors.js';
import { normalizedUrl } from '../../modules/inputs/prepare.js';
import { Router } from 'express';
import { z } from 'zod';
import type { RssService } from '../../modules/inputs/rss/rss.service.js';
import type { RssScheduler } from '../../modules/inputs/rss/rss.scheduler.js';

const createFeedSchema = z.object({ url: z.string().url(), title: z.string().trim().min(1).optional() });
const limitSchema = z.object({ limit: z.number().int().min(1).max(50).optional() });
const enabledSchema = z.object({ enabled: z.boolean() });

export function rssRouter(rss: Pick<RssService, 'listItems' | 'addFeed' | 'listFeeds' | 'deleteFeed' | 'setFeedEnabled' | 'syncFeed' | 'processPending' | 'retryItem'>, scheduler: Pick<RssScheduler, 'getStatus' | 'setEnabled' | 'trigger'>): Router {
  const router = Router();
  router.get('/items', async (req, res) => {
    const query = z.object({
      status: z.enum(['pending', 'processing', 'indexed_rss', 'indexed_fulltext', 'skipped', 'failed']).optional(),
      feedId: z.string().uuid().optional(),
      page: z.coerce.number().int().min(1).max(1_000_000).default(1),
      limit: z.coerce.number().int().min(1).max(100).default(20),
    }).parse(req.query);
    sendResult(res, await rss.listItems(query));
  });
  router.get('/scheduler', (_req, res) => sendResult(res, scheduler.getStatus()));
  router.patch('/scheduler', async (req, res) => {
    const { enabled } = enabledSchema.strict().parse(req.body);
    sendResult(res, await scheduler.setEnabled(enabled));
  });
  router.post('/scheduler/trigger', async (req, res) => {
    z.object({}).strict().parse(req.body ?? {});
    sendResult(res, await scheduler.trigger(), 202);
  });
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
