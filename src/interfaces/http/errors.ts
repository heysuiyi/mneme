import { AppError, errorMessages, type ErrorCode } from '../../shared/errors.js';
export type { ErrorCode } from '../../shared/errors.js';
export { AppError } from '../../shared/errors.js';
import { ZodError } from 'zod';
import { MulterError } from 'multer';

export const errorCatalog = {
  VALIDATION_ERROR: [400, errorMessages.VALIDATION_ERROR],
  INVALID_JSON: [400, errorMessages.INVALID_JSON],
  INVALID_REQUEST: [400, errorMessages.INVALID_REQUEST],
  PAYLOAD_TOO_LARGE: [413, errorMessages.PAYLOAD_TOO_LARGE],
  UNSUPPORTED_ENCODING: [415, errorMessages.UNSUPPORTED_ENCODING],
  FILE_REQUIRED: [400, errorMessages.FILE_REQUIRED],
  FILE_TYPE_UNSUPPORTED: [400, errorMessages.FILE_TYPE_UNSUPPORTED],
  FILE_UPLOAD_INVALID: [400, errorMessages.FILE_UPLOAD_INVALID],
  CONTENT_EMPTY: [400, errorMessages.CONTENT_EMPTY],
  URL_INVALID: [400, errorMessages.URL_INVALID],
  URL_FETCH_FAILED: [502, errorMessages.URL_FETCH_FAILED],
  URL_CONTENT_EMPTY: [422, errorMessages.URL_CONTENT_EMPTY],
  RSS_FEED_NOT_FOUND: [404, errorMessages.RSS_FEED_NOT_FOUND],
  RSS_FEED_DISABLED: [409, errorMessages.RSS_FEED_DISABLED],
  RSS_ITEM_NOT_RETRYABLE: [404, errorMessages.RSS_ITEM_NOT_RETRYABLE],
  RSS_SCHEDULER_RUNNING: [409, errorMessages.RSS_SCHEDULER_RUNNING],
  RSS_FETCH_FAILED: [502, errorMessages.RSS_FETCH_FAILED],
  EMBEDDING_FAILED: [502, errorMessages.EMBEDDING_FAILED],
  BOUNDARY_SCORING_FAILED: [502, errorMessages.BOUNDARY_SCORING_FAILED],
  SEARCH_TIME_INVALID: [400, errorMessages.SEARCH_TIME_INVALID],
  ROUTE_NOT_FOUND: [404, errorMessages.ROUTE_NOT_FOUND],
  MCP_SESSION_REQUIRED: [400, errorMessages.MCP_SESSION_REQUIRED],
  MCP_SESSION_NOT_FOUND: [404, errorMessages.MCP_SESSION_NOT_FOUND],
  INTERNAL_ERROR: [500, errorMessages.INTERNAL_ERROR],
} as const;

const fieldLabels: Record<string, string> = {
  title: '标题', content: '正文', source: '来源', url: '地址', query: '搜索词',
  limit: '数量', enabled: '启用状态', id: '标识', documentId: '文档标识',
};

export function normalizeError(error: unknown): { code: ErrorCode; status: number; message: string } {
  if (error instanceof AppError) return { code: error.code, status: errorCatalog[error.code][0], message: errorCatalog[error.code][1] };
  if (error instanceof ZodError) {
    const issue = error.issues[0];
    const label = issue ? fieldLabels[String(issue.path[0])] : undefined;
    return { code: 'VALIDATION_ERROR', status: 400, message: label ? `${label}格式不正确，请检查类型、必填项和取值范围` : errorCatalog.VALIDATION_ERROR[1] };
  }
  if (error instanceof MulterError) return normalizeError(new AppError(error.code === 'LIMIT_FILE_SIZE' ? 'PAYLOAD_TOO_LARGE' : 'FILE_UPLOAD_INVALID'));
  // Recognized body-parser failures only; never trust arbitrary error.status/message.
  const type = error && typeof error === 'object' && 'type' in error ? error.type : undefined;
  const parserCodes: Record<string, ErrorCode> = {
    'entity.parse.failed': 'INVALID_JSON', 'entity.too.large': 'PAYLOAD_TOO_LARGE',
    'encoding.unsupported': 'UNSUPPORTED_ENCODING', 'charset.unsupported': 'UNSUPPORTED_ENCODING',
    'request.aborted': 'INVALID_REQUEST', 'request.size.invalid': 'INVALID_REQUEST',
  };
  if (typeof type === 'string' && Object.hasOwn(parserCodes, type)) return normalizeError(new AppError(parserCodes[type]));
  return normalizeError(new AppError('INTERNAL_ERROR'));
}
