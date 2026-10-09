# Result 与异常管理

状态：Implemented。适用于 REST JSON 接口，包含健康检查；MCP 按自身协议处理，HEAD、CORS OPTIONS 没有 JSON 响应体。

## 响应契约

```ts
type Result<T> =
  | { code: 'SUCCESS'; message: string; data: T; requestId: string }
  | { code: ErrorCode; message: string; data: null; requestId: string };
```

成功统一提示“操作成功”，业务数据原样放入 data，HTTP 200/201 保持不变。失败固定 data=null，使用目录中的稳定错误码与中文提示，HTTP 状态与异常类别匹配。requestId 由服务端生成，与响应头一致。

不增加 success 布尔字段，避免它与 code 不一致。客户端依赖 code 判断业务分支，message 仅用于展示，允许后续优化措辞。重复入库仍是成功，检查 data.status；RSS 批处理成功完成但部分条目失败时仍返回 SUCCESS，检查 data.failed。

## 分层与扩展

1. `src/interfaces/http/result.ts` 提供 Result 类型和 sendResult，控制器显式调用；不覆盖 Express res.json，避免误封装 MCP 或重复嵌套。
2. `src/shared/errors.ts` 定义 AppError、稳定错误码及中文文案；`src/interfaces/http/errors.ts` 定义 HTTP 状态映射和 normalizeError。业务层抛出 AppError，不依赖 HTTP、Zod 或 Multer；禁止按异常英文文本猜测类别。
3. 输入层校验 Zod 参数、RSS UUID、URL 协议和上传文件；Multer/JSON 解析错误在统一入口分类。参数提示使用受控中文字段名，不透传校验器原始文本或用户值。
4. `src/interfaces/http/error-handler.ts` 记录错误日志、保留关联 ID，输出 Result；未知错误统一 500。响应已发送后交回 Express 处理，不尝试二次输出 JSON。
5. `src/interfaces/http/app.ts` 组装中间件与路由；`src/runtime/server.ts` 只承担配置、外部依赖初始化及监听。这样可在不连接生产服务的情况下验证完整 REST 契约。

新增业务异常应先添加错误码/中文文案/状态，再在明确的业务边界抛出 AppError，最后补契约测试与目录。允许保存 cause 供内部诊断，但不在响应中序列化 cause、堆栈或原始依赖消息。

网页抓取、RSS 下载解析和向量请求在各自边界转换为明确的 502 业务异常；没有显式识别的 ES、数据库或程序错误仍归为 INTERNAL_ERROR，不根据任意 error.status 将服务器故障伪装成用户参数错误。

## MCP 边界

不改变成功工具 content、JSON-RPC 或 SSE 的外层格式。工具执行失败先由日志模块记录，再归一化为 `isError: true` 和中文文本（含业务码）。应用处理的会话或请求解析错误采用 JSON-RPC error，包含中文 message 及 data.code/requestId。协议错误数值遵循 JSON-RPC 错误类别，与字符串业务码分开。

SDK 自身生成的协议及工具入参校验消息仍保留其默认行为，不强行翻译或改写 SDK 输出。请求体无法解析时 JSON-RPC id 为 null；会话级错误也不绑定具体请求 id。

## 兼容性与上线

这是 REST 响应格式变更：原来读取 `response.id`、`response.results`、`response.ok` 的客户端必须改为 `response.data.id`、`response.data.results`、`response.data.ok`。旧 `{ error }`、`{ updated: false }`、`{ reset: false }` 错误结构统一改为失败 Result。

不存在的 Feed 返回 404，停用 Feed 同步返回 409，非法 UUID 返回 400；文档删除继续保持幂等，不存在时成功返回 data.deletedChunks=0。无法重试的条目保持原有 404 语义，不区分不存在与非失败状态。

现有 Docker/GitHub 部署健康检查仅检查 HTTP 成功状态，无需修改。外部客户端需配套升级；本次仅修改代码和文档，没有执行生产部署。

## 验证

执行 `npm run build` 和 `npm test`。契约测试覆盖成功接口封装、HTTP 状态、中文提示、关联 ID、参数校验、404、409、502/500、文件上传及超限、非法 JSON、MCP 协议边界和业务异常源头。真实 MCP SDK 的握手、工具结果和日志关联测试继续运行。测试不访问线上依赖。

## 错误码目录

目录以 `src/interfaces/http/errors.ts` 为准。VALIDATION_ERROR 可能用首个错误字段的中文名称生成更具体的提示。

| code | HTTP | 中文提示 |
|---|---|---|
| `RSS_SCHEDULER_RUNNING` | 409 | RSS 调度任务正在执行 |
| `VALIDATION_ERROR` | 400 | 请求参数不正确，请检查后重试 |
| `INVALID_JSON` | 400 | 请求体不是有效的 JSON |
| `INVALID_REQUEST` | 400 | 请求格式不正确 |
| `PAYLOAD_TOO_LARGE` | 413 | 请求内容过大，最大支持 5 MB |
| `UNSUPPORTED_ENCODING` | 415 | 不支持该请求编码 |
| `FILE_REQUIRED` | 400 | 请通过 file 字段上传文件 |
| `FILE_TYPE_UNSUPPORTED` | 400 | 仅支持上传 .md 或 .txt 文件 |
| `FILE_UPLOAD_INVALID` | 400 | 文件上传格式不正确，请通过 file 字段上传一个文件 |
| `CONTENT_EMPTY` | 400 | 正文内容不能为空 |
| `URL_INVALID` | 400 | 请输入有效的 HTTP 或 HTTPS 地址 |
| `URL_FETCH_FAILED` | 502 | 网页抓取失败，请检查地址或稍后重试 |
| `URL_CONTENT_EMPTY` | 422 | 网页中未找到可读取的正文 |
| `RSS_FEED_NOT_FOUND` | 404 | RSS 订阅源不存在 |
| `RSS_FEED_DISABLED` | 409 | RSS 订阅源已停用，请启用后再同步 |
| `RSS_ITEM_NOT_RETRYABLE` | 404 | 未找到可重试的失败条目 |
| `RSS_FETCH_FAILED` | 502 | RSS 订阅源抓取或解析失败，请稍后重试 |
| `EMBEDDING_FAILED` | 502 | 向量服务暂时不可用，请稍后重试 |
| `BOUNDARY_SCORING_FAILED` | 502 | 切片边界评分失败，请检查 Laya 服务后重试 |
| `ROUTE_NOT_FOUND` | 404 | 请求的接口不存在 |
| `MCP_SESSION_REQUIRED` | 400 | 请提供 MCP 会话标识 |
| `MCP_SESSION_NOT_FOUND` | 404 | MCP 会话不存在或已失效，请重新连接 |
| `INTERNAL_ERROR` | 500 | 服务内部异常，请稍后重试 |
