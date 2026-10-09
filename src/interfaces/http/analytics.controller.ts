import { Router } from 'express';
import { z } from 'zod';
import type { AnalyticsService } from '../../runtime/analytics/analytics.service.js';
import { sendResult } from './result.js';

export function analyticsRouter(service: Pick<AnalyticsService, 'overview' | 'trend' | 'runs'>) {
  const router = Router();
  router.get('/overview', async (_req, res) => sendResult(res, await service.overview()));
  router.get('/trend', async (req, res) => {
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(366).default(30) }).parse(req.query);
    sendResult(res, await service.trend(days));
  });
  router.get('/runs', async (req, res) => {
    const { page, pageSize } = z.object({
      page: z.coerce.number().int().min(1).max(1_000_000).default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(20),
    }).parse(req.query);
    sendResult(res, await service.runs(page, pageSize));
  });
  return router;
}
