export const errorMessages = {
  VALIDATION_ERROR: '请求参数不正确，请检查后重试',
  INVALID_JSON: '请求体不是有效的 JSON',
  INVALID_REQUEST: '请求格式不正确',
  PAYLOAD_TOO_LARGE: '请求内容过大，最大支持 5 MB',
  UNSUPPORTED_ENCODING: '不支持该请求编码',
  FILE_REQUIRED: '请通过 file 字段上传文件',
  FILE_TYPE_UNSUPPORTED: '仅支持上传 .md 或 .txt 文件',
  FILE_UPLOAD_INVALID: '文件上传格式不正确，请通过 file 字段上传一个文件',
  CONTENT_EMPTY: '正文内容不能为空',
  URL_INVALID: '请输入有效的 HTTP 或 HTTPS 地址',
  URL_FETCH_FAILED: '网页抓取失败，请检查地址或稍后重试',
  URL_CONTENT_EMPTY: '网页中未找到可读取的正文',
  RSS_FEED_NOT_FOUND: 'RSS 订阅源不存在',
  RSS_FEED_DISABLED: 'RSS 订阅源已停用，请启用后再同步',
  RSS_ITEM_NOT_RETRYABLE: '未找到可重试的失败条目',
  RSS_SCHEDULER_RUNNING: 'RSS 调度任务正在执行',
  RSS_FETCH_FAILED: 'RSS 订阅源抓取或解析失败，请稍后重试',
  EMBEDDING_FAILED: '向量服务暂时不可用，请稍后重试',
  BOUNDARY_SCORING_FAILED: '切片边界评分失败，请检查 Laya 服务后重试',
  SEARCH_TIME_INVALID: '时间参数格式不正确：请使用带时区的 ISO 8601 时间，且 from 必须早于 to',
  ROUTE_NOT_FOUND: '请求的接口不存在',
  MCP_SESSION_REQUIRED: '请提供 MCP 会话标识',
  MCP_SESSION_NOT_FOUND: 'MCP 会话不存在或已失效，请重新连接',
  INTERNAL_ERROR: '服务内部异常，请稍后重试',
} as const;

export type ErrorCode = keyof typeof errorMessages;

/** Only catalogued, trusted messages may cross the response boundary. */
export class AppError extends Error {
  constructor(readonly code: ErrorCode, options?: ErrorOptions) {
    super(errorMessages[code], options);
    this.name = 'AppError';
  }
}
