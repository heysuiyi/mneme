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

## 存储与引擎状态

### `GET /system/stats`

返回本项目索引的物理统计和数据库可用状态。结果缓存 5 秒，`checkedAt` 为采样完成时间。HTTP 200，`data` 示例：

```json
{
  "checkedAt": "2026-09-07T01:00:00.000Z",
  "postgres": { "status": "available" },
  "elasticsearch": {
    "status": "available", "index": "knowledge_chunks",
    "chunks": 300, "primaryStoreBytes": 1024000, "totalStoreBytes": 2048000
  }
}
```

`index` 为实际配置索引名；`chunks` 是主分片中尚未删除的 Lucene 文档数，当前无 nested 映射时对应物理 Chunk 数，可能包含历史版本，不是有效文章数。`primaryStoreBytes` 为主分片存储字节数；`totalStoreBytes` 包含已分配副本。统计不包括共享集群中的其他索引。

两个引擎分别探测。某个引擎探测失败时，其 `status` 为 `unavailable`，ES 指标为 null，保留另一个引擎的结果，不返回底层异常。探测失败可能由权限不足或超时导致，不等同于确定宕机；ES 分片统计不完整也按不可用处理。此接口不替代 `/health`。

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
        "headingPath": ["State management", "Reducers"],
        "content": "与查询最相关的文本分块。",
        "source": "manual",
        "url": "https://example.com/article",
        "documentId": "21f26c3d-5d4e-4d55-a913-4ce3ccf48af5",
        "version": 1,
        "chunkingVersion": 2,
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

### `GET /rss/items`

分页查看条目，例如 `/rss/items?status=failed&limit=5` 用于异常卡片。

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `status` | string | 不限制 | pending、processing、indexed_rss、indexed_fulltext、skipped、failed。 |
| `feedId` | UUID | 不限制 | 按订阅源筛选；不存在的源返回空列表。 |
| `page` | integer | 1 | 范围 1–1000000。 |
| `limit` | integer | 20 | 每页条数，范围 1–100。 |

按条目 `updatedAt`、ID 倒序返回；状态变化期间分页结果可能移动。响应 `data`：

```json
{
  "page": 1, "limit": 5, "total": 1,
  "items": [{
    "id": "ce2844f9-9800-46ed-8050-f49a0888c811",
    "title": "示例文章", "url": "https://example.com/article",
    "feedId": "21f26c3d-5d4e-4d55-a913-4ce3ccf48af5", "feedTitle": "示例源",
    "status": "failed", "processedAt": "2026-09-07T01:00:00+00:00",
    "updatedAt": "2026-09-07T01:00:00+00:00", "documentId": null,
    "errorMessage": "条目缺少可用正文和文章地址"
  }]
}
```

标题、URL、源标题、处理时间、文档 ID 均可能为 null。`errorMessage` 只对失败条目返回受控提示；未知错误提示按条目标识查询日志，不暴露原始 SQL、配置或堆栈。列表不返回原始正文、原始载荷或向量。`total` 为筛选后的总数，超出末页仍返回真实总数和空 items。

### `GET /rss/scheduler`

查看当前进程调度状态，响应 `data`：

```json
{
  "enabled": true, "running": false, "currentRunId": null,
  "lastFinishedAt": "2026-09-07T01:00:00.000Z",
  "nextRunAt": "2026-09-07T01:30:00.000Z",
  "intervalMinutes": 30, "batchSize": 10
}
```

`lastFinishedAt` 是最近一次结束的轮次时间，包含失败轮次，首次运行前为 null；启动时从历史恢复。`nextRunAt` 是下次计划触发时间，关闭时为 null；任务尚未结束时跳过触发，并非保证执行时间。执行期间 `currentRunId` 为本轮 ID，否则为 null。

### `POST /rss/scheduler/trigger`

请求体可省略或传 `{}`。立即异步执行一轮：串行同步所有启用源，再处理 `batchSize` 条待处理数据，单源失败继续其他源。响应 HTTP 202，`data` 为 `{ "runId": "UUID" }`。通过 `/rss/scheduler` 查看当前执行状态，通过 `/analytics/runs` 按 ID 查找历史结果。

已有轮次运行时返回 HTTP 409、`RSS_SCHEDULER_RUNNING`；自动调度关闭时仍允许手动执行。接受请求前先持久化历史，保存失败返回错误且不启动任务。一次只消费一批积压条目，不保证清空队列。防重叠覆盖定时轮次和手动轮次，原有单源同步与 `/rss/process` 不属于调度轮次。

### `PATCH /rss/scheduler`

请求体为 `{ "enabled": false }` 或 `{ "enabled": true }`，只接受布尔值；成功返回与 GET 相同的状态结构。设置保存到 PostgreSQL 后才生效，保存失败保持当前开关。

首次启动用 `RSS_SCHEDULER_ENABLED` 初始化设置，之后以数据库设置为准，修改配置文件不覆盖已保存的开关。关闭时停止后续自动触发，当前轮次继续执行；重新启用从一个完整间隔后触发，需要立即执行时调用 trigger。重复启用不重置已有定时器。服务启动时如果开关开启，仍立即执行一轮。沿用单进程部署约定，不提供多实例分布式调度锁。

### `POST /rss/items/:id/retry`

将状态为 `failed` 的条目重置为 `pending`。只有失败条目可重试。

重试只重新排队，不立即执行处理；可等待自动调度或调用手动 trigger。

成功响应 `200`，`data` 为 `{ "reset": true }`；未找到条目或该条目不是失败状态时响应 `404`，错误码为 `RSS_ITEM_NOT_RETRYABLE`，`data` 为 `null`。

## 数据可视化统计

`/analytics` 为前端仪表盘提供只读数据，统一返回 Result。部署前执行 `npm run db:migrate`，创建任务历史表。可搭配 `/documents/recent` 展示文章列表，搭配现有 RSS 接口管理订阅源。

### `GET /analytics/overview`

返回当前数据库快照统计，`data` 示例：

```json
{
  "documents": 100,
  "feeds": 5,
  "enabledFeeds": 4,
  "rssItems": 130,
  "documentsBySource": { "rss": 90, "url": 5, "text": 3, "file": 2 },
  "itemsByStatus": { "pending": 20, "processing": 0, "indexed_rss": 70, "indexed_fulltext": 20, "skipped": 15, "failed": 5 },
  "scheduler": { "enabled": true, "intervalMinutes": 30, "batchSize": 10 }
}
```

- `documents` 和 `documentsBySource`：PG 中 `current=true` 且未删除的有效文章，不包含历史版本；不是 ES 分块数或物理存储容量。
- `rssItems` 和 `itemsByStatus`：当前仍保留的 RSS 条目及其最新状态，各状态始终返回，空库为 0。`indexed_rss`/`indexed_fulltext` 是处理成功数，`skipped` 可能包含重复文章，不代表新增文章。删除 Feed 会级联删除其条目，但不会自动删除知识库文章，因此两类数量不能直接相减。
- `scheduler`：当前进程配置；间隔为固定轮询间隔，启动立即执行，上一轮未结束时跳过该次触发，不保证精确的下一轮执行时间。

### `GET /analytics/trend?days=30`

`days` 为整数，范围 1–366，默认 30。返回包含今天的连续 UTC 自然日，升序排列，无数据日期补 0：

```json
{ "timezone": "UTC", "days": 1, "items": [{ "date": "2026-09-07", "publishedVersions": 12, "newRssItems": 18 }] }
```

`publishedVersions` 按文章版本的 `ingested_at` 计数，包含更新发布的版本及已软删除版本，不是独立文章新增数，重复入库不会新增版本。`newRssItems` 按条目 `created_at` 计数，条目更新/重新排队不计为新增；删除 Feed 后相关历史统计也随之减少。旧数据回填保留的时间决定历史归属，无法还原未记录的操作事件。

### `GET /analytics/runs?page=1&pageSize=20`

`page` 为 1–1000000 的整数，默认 1；`pageSize` 为 1–100 的整数，默认 20。按开始时间、ID 倒序分页，超出范围的页面返回空数组和真实总数。

```json
{
  "page": 1, "pageSize": 20, "total": 1,
  "items": [{
    "id": "ce2844f9-9800-46ed-8050-f49a0888c811",
    "startedAt": "2026-09-07T01:00:00+00:00",
    "finishedAt": "2026-09-07T01:00:02+00:00",
    "durationMs": 2000, "status": "completed",
    "counters": { "feeds": 1, "syncedFeeds": 1, "failedFeeds": 0, "fetched": 12, "queued": 10, "notModifiedFeeds": 0, "claimed": 10, "indexedRss": 6, "indexedFulltext": 2, "skipped": 2, "failed": 0 }
  }]
}
```

状态：`running` 执行中，`completed` 无失败，`partial` 部分 Feed 同步或条目处理失败，`failed` 整轮异常，`interrupted` 服务启动时发现上次未完成。运行中或中断记录的 `finishedAt`、`durationMs` 为 null，`counters` 为 `{}`，前端应显示未知而非 0。计数在整轮结束后写入，耗时单位为毫秒。

`feeds` 是本轮启用源数，`syncedFeeds` 含 304 响应，`failedFeeds` 是同步失败数；`fetched`/`queued` 累加同步接口结果，`queued` 可能包含重新排队的旧条目。其余字段与 `/rss/process` 一致，处理队列可能包含此前轮次的积压，不应当作本轮抓取转化率。

历史从升级后开始记录，涵盖自动调度和手动 trigger 轮次；单源同步和 `/rss/process` 不产生轮次历史，但会改变总览和趋势。沿用项目单进程运行约定，启动会将遗留 running 标为 interrupted。自动轮次记录失败会写日志且继续工作，因此数据库故障期间可能缺失记录或留下 running 状态；手动 trigger 的初始记录失败则不启动工作。任务历史暂不自动清理，不返回底层错误信息。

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
