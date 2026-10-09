import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { RequestHandler } from 'express';
import { createLogger, withLogContext } from '../../runtime/logging/logger.js';

const logger = createLogger('http');

export const requestLogging: RequestHandler = (req, res, next) => {
  // Generate locally: caller-controlled headers cannot forge correlation IDs.
  const requestId = randomUUID();
  const started = performance.now();
  res.setHeader('X-Request-Id', requestId);
  withLogContext({ requestId }, () => {
    let recorded = false;
    const complete = (aborted: boolean) => {
      if (recorded) return;
      recorded = true;
      withLogContext({ requestId }, () => {
        const fields = {
          method: req.method,
          // Route templates only; never raw paths, query strings or headers.
          route: req.route ? `${req.baseUrl}${String(req.route.path)}` : 'unmatched',
          statusCode: aborted ? 499 : res.statusCode,
          durationMs: Math.round((performance.now() - started) * 100) / 100,
        };
        if (fields.statusCode >= 500) logger.error('http.request.completed', fields);
        else if (fields.statusCode >= 400) logger.warn('http.request.completed', fields);
        else if (req.route?.path === '/health') logger.debug('http.request.completed', fields);
        else logger.info('http.request.completed', fields);
      });
    };
    res.once('finish', () => complete(false));
    res.once('close', () => complete(!res.writableFinished));
    next();
  });
};

// Compatibility export; exception policy lives in the HTTP layer.
export { errorHandler as errorLogging } from './error-handler.js';
