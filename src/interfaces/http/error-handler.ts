import type { ErrorRequestHandler, RequestHandler } from 'express';
import { createLogger } from '../../runtime/logging/logger.js';
import { AppError, normalizeError } from './errors.js';
import type { Result } from './result.js';

const logger = createLogger('http');
export const notFound: RequestHandler = (_req, _res, next) => next(new AppError('ROUTE_NOT_FOUND'));

export const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  const normalized = normalizeError(error);
  logger[normalized.status >= 500 ? 'error' : 'warn']('http.request.failed', { statusCode: normalized.status, errorCode: normalized.code, error });
  if (res.headersSent) { next(error); return; }
  const requestId = String(res.getHeader('X-Request-Id') ?? '');
  if (res.locals.mcp) {
    res.status(normalized.status).json({ jsonrpc: '2.0', id: null, error: {
      code: normalized.code === 'INVALID_JSON' ? -32700 : normalized.status >= 500 ? -32603 : -32600,
      message: normalized.message, data: { code: normalized.code, requestId },
    } });
    return;
  }
  const result: Result<never> = { code: normalized.code, message: normalized.message, data: null, requestId };
  res.status(normalized.status).json(result);
};
