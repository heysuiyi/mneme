import { ZodError } from 'zod';
import { MulterError } from 'multer';

export const errorCatalog = {
  VALIDATION_ERROR: [400, '请求参数不正确，请检查后重试'],
  INVALID_JSON: [400, '请求体不是有效的 JSON'],
  INVALID_REQUEST: [400, '请求格式不正确'],
  PAYLOAD_TOO_LARGE: [413, '请求内容过大，最大支持 5 MB'],
  UNSUPPORTED_ENCODING: [415, '不支持该请求编码'],
  FILE_REQUIRED: [400, '请通过 file 字段上传文件'],
  FILE_TYPE_UNSUPPORTED: [400, '仅支持上传 .md 或 .txt 文件'],
  FILE_UPLOAD_INVALID: [400, '文件上传格式不正确，请通过 file 字段上传一个文件'],
  CONTENT_EMPTY: [400, '正文内容不能为空'],
  URL_INVALID: [400, '请输入有效的 HTTP 或 HTTPS 地址'],
  URL_FETCH_FAILED: [502, '网页抓取失败，请检查地址或稍后重试'],
  URL_CONTENT_EMPTY: [422, '网页中未找到可读取的正文'],
  RSS_FEED_NOT_FOUND: [404, 'RSS 订阅源不存在'],
  RSS_FEED_DISABLED: [409, 'RSS 订阅源已停用，请启用后再同步'],
  RSS_ITEM_NOT_RETRYABLE: [404, '未找到可重试的失败条目'],
  RSS_SCHEDULER_RUNNING: [409, 'RSS 调度任务正在执行'],
  RSS_FETCH_FAILED: [502, 'RSS 订阅源抓取或解析失败，请稍后重试'],
  EMBEDDING_FAILED: [502, '向量服务暂时不可用，请稍后重试'],
  SEARCH_TIME_INVALID: [400, '时间参数格式不正确：请使用带时区的 ISO 8601 时间，且 from 必须早于 to'],
  ROUTE_NOT_FOUND: [404, '请求的接口不存在'],
  MCP_SESSION_REQUIRED: [400, '请提供 MCP 会话标识'],
  MCP_SESSION_NOT_FOUND: [404, 'MCP 会话不存在或已失效，请重新连接'],
  INTERNAL_ERROR: [500, '服务内部异常，请稍后重试'],
} as const;

export type ErrorCode = keyof typeof errorCatalog;

/** Only catalogued, trusted messages may cross the response boundary. */
export class AppError extends Error {
  readonly status: number;
  constructor(readonly code: ErrorCode, options?: ErrorOptions) {
    super(errorCatalog[code][1], options);
    this.name = 'AppError';
    this.status = errorCatalog[code][0];
  }
}

const fieldLabels: Record<string, string> = {
  title: '标题', content: '正文', source: '来源', url: '地址', query: '搜索词',
  limit: '数量', enabled: '启用状态', id: '标识', documentId: '文档标识',
};

export function normalizeError(error: unknown): { code: ErrorCode; status: number; message: string } {
  if (error instanceof AppError) return { code: error.code, status: error.status, message: errorCatalog[error.code][1] };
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
