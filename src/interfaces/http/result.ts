import type { Response } from 'express';
import type { ErrorCode } from './errors.js';

export type Result<T> =
  | { code: 'SUCCESS'; message: string; data: T; requestId: string }
  | { code: ErrorCode; message: string; data: null; requestId: string };

export function sendResult<T>(res: Response, data: T, status = 200): void {
  const result: Result<T> = { code: 'SUCCESS', message: '操作成功', data, requestId: String(res.getHeader('X-Request-Id') ?? '') };
  res.status(status).json(result);
}
