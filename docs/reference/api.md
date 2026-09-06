# Mneme 接口文档

本文档以当前服务端实现为准，描述 Mneme V0.1 的 HTTP API 与 MCP 接口。

## 基本约定

- 默认服务地址：`http://localhost:3010`
- JSON 请求使用 `Content-Type: application/json`；上传文件使用 `multipart/form-data`。
- 所有响应都会带有服务端生成的 `X-Request-Id` 响应头，可用于排查日志。
- HTTP API 当前未内置认证。生产环境应在反向代理或 API Gateway 层配置 HTTPS 与认证，尤其是 `/mcp`。
- CORS 已启用。

### 统一 Result 响应

所有 REST JSON 响应（包含 `/health`）统一为以下格式；MCP 保留 JSON-RPC/Streamable HTTP 协议格式，HEAD 与 CORS OPTIONS 无响应体。

```json
{
  "code": "SUCCESS",
  "message": "操作成功",
  "data": { "ok": true },
  "requestId": "a4f495da-7e15-42c6-996d-96a51a4c2c19"
}
```

- `code`：稳定字符串码；成功为 `SUCCESS`，失败按错误码判断，不解析中文提示。
- `message`：中文提示；参数校验会指出首个错误字段，不回显输入值。
- `data`：成功时为原业务数据，失败时固定为 `null`。
- `requestId`：与 `X-Request-Id` 响应头相同，用于查询日志；CORS 已暴露此响应头。
- HTTP 状态码仍保留原有语义，创建成功为 201；失败不是 HTTP 200。

### 通用错误响应

例如订阅源不存在时返回 HTTP `404`：

```json
{
  "code": "RSS_FEED_NOT_FOUND",
  "message": "RSS 订阅源不存在",
  "data": null,
  "requestId": "a4f495da-7e15-42c6-996d-96a51a4c2c19"
}
```

参数错误/非法 JSON 为 400；资源不存在为 404；订阅源停用为 409；请求或文件超过 5 MB 为 413；不支持的请求编码为 415；网页没有正文为 422；网页、RSS、向量上游失败为 502；未知异常为 500。未知路径返回统一 404 Result，不再返回 HTML。

完整错误码与异常分层见 [Result 与异常管理](./result.md)。未知异常不返回原始 message、堆栈、SQL 或服务端配置。

**迁移提醒：** 原响应对象移到 `data` 下，例如 `response.results` 改为 `response.data.results`，新增 Feed 的 `response.id` 改为 `response.data.id`。以下多行成功响应示例为完整 Result；行内注明 `data` 的示例只展示业务字段。

## 健康检查

### `GET /health`

检查服务是否已启动并完成 Elasticsearch 索引初始化。

响应 `200`：

```json
{
  "code": "SUCCESS",
  "message": "操作成功",
  "data": {
    "ok": true
  },
  "requestId": "a4f495da-7e15-42c6-996d-96a51a4c2c19"
}
```

## 知识入库

入库会规范化内容、按内容哈希去重、分块、生成向量并写入 Elasticsearch。成功创建或命中重复内容均返回入库结果；重复内容的 `chunks` 为 `0`。

### `POST /ingest/text`

直接写入文本内容。

请求体：

```json
{
  "title": "LangGraph Notes",
  "content": "要入库的正文，不能为空。",
  "source": "manual"
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `content` | string | 是 | 非空正文。 |
| `title` | string | 否 | 非空标题。 |
| `source` | string | 否 | 来源标识；默认 `manual`。 |

响应 `201`：

```json
{
  "code": "SUCCESS",
  "message": "操作成功",
  "data": {
    "documentId": "21f26c3d-5d4e-4d55-a913-4ce3ccf48af5",
    "status": "indexed",
    "chunks": 3
  },
  "requestId": "a4f495da-7e15-42c6-996d-96a51a4c2c19"
}
```

`status` 为 `indexed` 或 `duplicate`。当为 `duplicate` 时，`documentId` 是已存在文档的 ID。

### `POST /ingest/url`

抓取并写入网页。URL 的 fragment（`#...`）会被移除后作为规范化 URL。

请求体：

```json
{ "url": "https://example.com/article" }
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `url` | string | 是 | 合法的 HTTP 或 HTTPS 绝对 URL。 |

响应为 `201`，结构同 `POST /ingest/text`。同一规范化 URL 内容更新时，旧分块会先删除，再写入新版本。

### `POST /ingest/file`

上传 UTF-8 编码的 Markdown 或纯文本文件。

- 请求类型：`multipart/form-data`
- 文件字段名：`file`
- 仅接受 `.md`、`.txt`
- 单文件最大：5 MB

PowerShell 示例：

```powershell
Invoke-RestMethod http://localhost:3000/ingest/file -Method Post -Form @{ file = Get-Item ./notes.md }
```

响应为 `201`，结构同 `POST /ingest/text`。文件名会作为 `title` 和 `source`。

## 搜索

### `POST /search`

以 BM25 与向量检索的加权结果搜索知识库，并按 `documentId` 去重，每个文档最多返回一个最佳匹配分块。

请求体：

```json
{
  "query": "LangGraph 的状态管理",
  "limit": 5
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `query` | string | 是 | 非空搜索词。 |
| `limit` | integer | 否 | 返回文档数，范围 `1`–`20`，默认 `5`。 |

响应 `200`：

```json
{
  "code": "SUCCESS",
  "message": "操作成功",
  "data": {
    "results": [
      {
        "title": "LangGraph Notes",
        "content": "与查询最相关的文本分块。",
        "source": "manual",
        "url": "https://example.com/article",
        "documentId": "21f26c3d-5d4e-4d55-a913-4ce3ccf48af5",
        "score": 0.87
      }
    ]
  },
  "requestId": "a4f495da-7e15-42c6-996d-96a51a4c2c19"
}
```

`title` 与 `url` 仅在原始文档具备对应字段时出现；`score` 是本次混合检索中的相对分数，不应跨请求比较。

## 文档列表

### `GET /documents/recent`

倒序分页查询当前有效文章，按入库时间 `ingestedAt` 从新到旧排列；入库时间相同时按 `documentId` 倒序，确保翻页顺序稳定。已删除和历史版本不会返回，文章内容为首个分块且不包含向量。

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `page` | integer | 否 | 页码，从 `1` 开始，默认 `1`。 |
| `pageSize` | integer | 否 | 每页数量，范围 `1`–`50`，默认 `10`。 |

响应 `200`（以下仅展示 `data`）：

```json
{
  "items": [{
    "documentId": "21f26c3d-5d4e-4d55-a913-4ce3ccf48af5",
    "version": 1,
    "title": "LangGraph Notes",
    "content": "文章首个分块。",
    "ingestedAt": "2026-09-06T01:00:00.000Z"
  }],
  "page": 1,
  "pageSize": 10,
  "total": 42
}
```

## 文档删除

### `DELETE /documents/:documentId`

删除指定文档的全部 Elasticsearch 分块。即使文档不存在，也返回 `200`。

响应 `200`：

```json
{
  "code": "SUCCESS",
  "message": "操作成功",
  "data": {
    "documentId": "21f26c3d-5d4e-4d55-a913-4ce3ccf48af5",
    "deletedChunks": 3
  },
  "requestId": "a4f495da-7e15-42c6-996d-96a51a4c2c19"
}
```

## RSS Feed 管理与处理

RSS/Atom Feed 元数据和原始条目存储在 PostgreSQL；条目同步与正文入库是两个独立步骤。`RSS_SCHEDULER_ENABLED` 未设为 `false` 时，服务启动后会自动处理启用的 Feed；也可调用以下接口手动触发。

路径参数 `:id` 必须为 UUID，否则返回 400 `VALIDATION_ERROR`。同步不存在的 Feed 返回 404 `RSS_FEED_NOT_FOUND`，同步已停用的 Feed 返回 409 `RSS_FEED_DISABLED`。

### `POST /rss/feeds`

新增 Feed；重复 URL 会更新可选标题并返回原有 ID。

请求体：

```json
{ "url": "https://example.com/feed.xml", "title": "Example" }
```

响应 `201`：

```json
{
  "code": "SUCCESS",
  "message": "操作成功",
  "data": {
    "id": "ce2844f9-9800-46ed-8050-f49a0888c811"
  },
  "requestId": "a4f495da-7e15-42c6-996d-96a51a4c2c19"
}
```

### `GET /rss/feeds`

响应 `200`：

```json
{
  "code": "SUCCESS",
  "message": "操作成功",
  "data": {
    "feeds": [
      {
        "id": "ce2844f9-9800-46ed-8050-f49a0888c811",
        "url": "https://example.com/feed.xml",
        "title": "Example",
        "enabled": true,
        "etag": "\"abc\"",
        "lastModified": "Wed, 05 Sep 2026 00:00:00 GMT"
      }
    ]
  },
  "requestId": "a4f495da-7e15-42c6-996d-96a51a4c2c19"
}
```

`title`、`etag`、`lastModified` 可能缺失。

### `PATCH /rss/feeds/:id`

启用或暂停 Feed。

请求体：

```json
{ "enabled": false }
```

存在时响应 `200`，`data` 为 `{ "updated": true, "enabled": false }`；不存在时响应 `404`，错误码为 `RSS_FEED_NOT_FOUND`，`data` 为 `null`。

### `DELETE /rss/feeds/:id`

删除 Feed。

存在时响应 `200`，`data` 为 `{ "deleted": true }`；不存在时响应 `404`，错误码为 `RSS_FEED_NOT_FOUND`，`data` 为 `null`。

### `POST /rss/feeds/:id/sync`

下载并解析一个启用的 Feed，将新条目写入待处理队列，不会立即写入 Elasticsearch。已启用 HTTP 条件请求，未变更时不会重复下载正文。

响应 `200`：

```json
{
  "code": "SUCCESS",
  "message": "操作成功",
  "data": {
    "fetched": 12,
    "queued": 12,
    "notModified": false
  },
  "requestId": "a4f495da-7e15-42c6-996d-96a51a4c2c19"
}
```

当上游返回 `304 Not Modified` 时，本接口仍返回 HTTP 200，`data` 为：`{ "fetched": 0, "queued": 0, "notModified": true }`。

### `POST /rss/process`

认领并处理待处理条目。优先使用长度至少 160 字符的 RSS 正文；正文不足时抓取文章 URL。处理成功后，内容会写入 Elasticsearch。

请求体（可省略或传空对象）：

```json
{ "limit": 10 }
```

`limit` 的范围为 `1`–`50`，默认 `10`。

响应 `200`：

```json
{
  "code": "SUCCESS",
  "message": "操作成功",
  "data": {
    "claimed": 10,
    "indexedRss": 6,
    "indexedFulltext": 2,
    "skipped": 1,
    "failed": 1
  },
  "requestId": "a4f495da-7e15-42c6-996d-96a51a4c2c19"
}
```

### `POST /rss/items/:id/retry`

将状态为 `failed` 的条目重置为 `pending`。只有失败条目可重试。

成功响应 `200`，`data` 为 `{ "reset": true }`；未找到条目或该条目不是失败状态时响应 `404`，错误码为 `RSS_ITEM_NOT_RETRYABLE`，`data` 为 `null`。

## MCP（Streamable HTTP）

MCP 端点为 `POST/GET/DELETE /mcp`，遵循 MCP Streamable HTTP transport。客户端首次以 JSON-RPC 请求 `POST /mcp` 建立会话，服务会在响应中返回 `mcp-session-id`；后续同一会话的 `POST`、`GET` 与 `DELETE` 均须携带此请求头。

会话相关错误：缺少 GET 会话 ID 返回 `400`，未知 GET/POST/DELETE 会话 ID 返回 `404`。应用生成的会话错误使用 JSON-RPC `error`，中文消息位于 `error.message`，业务码和关联 ID 位于 `error.data`。请使用支持 Streamable HTTP 的 MCP 客户端或 SDK，不要将其当作普通 REST API 调用。

服务注册以下工具：

| 工具 | 输入 | 返回 |
|---|---|---|
| `search_knowledge` | `query`（非空字符串），`limit`（可选，1–20） | 与 `/search` 的 `data.results` 数组等价的 JSON 文本。 |
| `get_document` | `documentId`（非空字符串） | 指定文档的全部分块，按 `chunkIndex` 升序返回的 JSON 文本。 |
| `list_recent` | `limit`（可选，1–50；默认 10） | 最近入库的分块列表，JSON 文本。 |

MCP 工具成功结果封装在 MCP 的 `content` 数组中，元素类型为 `text`，其 `text` 字段是格式化 JSON 字符串。工具执行业务异常返回 `isError: true` 与中文提示及稳定错误码，不套 Result、不暴露底层异常。SDK 自身产生的协议/参数校验消息保持 SDK 默认行为。

## 快速调用示例

```powershell
# 写入文本
Invoke-RestMethod http://localhost:3000/ingest/text -Method Post -ContentType 'application/json' -Body '{"title":"示例","content":"Mneme 是一个知识检索服务。"}'

# 搜索
Invoke-RestMethod http://localhost:3000/search -Method Post -ContentType 'application/json' -Body '{"query":"Mneme 是什么","limit":5}'

# 新增、同步并处理 RSS
$feed = Invoke-RestMethod http://localhost:3000/rss/feeds -Method Post -ContentType 'application/json' -Body '{"url":"https://example.com/feed.xml"}'
Invoke-RestMethod "http://localhost:3000/rss/feeds/$($feed.data.id)/sync" -Method Post
Invoke-RestMethod http://localhost:3000/rss/process -Method Post -ContentType 'application/json' -Body '{"limit":10}'
```

## 检索参数与版本修复补充

`POST /search` 与 MCP `search_knowledge` 共用以下可选参数：

| 参数 | 默认 | 说明 |
|---|---|---|
| mode | balanced | balanced：0.4/0.6 混合；exact：连续文本核验，不用向量；explore：更大候选池和 0.2/0.8 混合 |
| depth | snippet | context 补同版本相邻片段；不改变 mode |
| time.from / time.to | 不限制 | 带时区的 ISO 时间，按 publishedAt 左闭右开过滤，未知发布时间不匹配显式区间 |
| time.preferRecent | true | 轻量来源时间加分；可显式关闭 |

搜索结果包含 version、publishedAt、updatedAt、ingestedAt、truncated；正文每条最多 4000 字符，总计最多 24000 字符。无当前版本或未发布版本不会返回。MCP `get_document` 可以传正整数 version 固定读取已发布的旧版，默认读取 current；已删除或未发布时返回空数组。`list_recent` 按 PG current 文档的 ingestedAt 排序，两者不再输出向量。

升级、重试与单进程运行约定见 [检索修复说明](../operations/retrieval-fixes.md)。
