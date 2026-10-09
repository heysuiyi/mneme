# V0.1 MVP 架构与契约

本文保留初始 MVP 设计记录。当前模块划分以 [核心模块架构](./core-modules.md) 为准，文档版本和 PG/ES 协作以 [Retrieval Runtime](./retrieval-runtime.md) 为准。

> 状态：**部分 Implemented**。文本/URL/文件入库、ES 混合检索、MCP、PostgreSQL RSS 持久化、手动与进程内自动 RSS 同步已实现；评测基线仍待完成。

## 1. 目标与边界

目标是完成一个可验证的资料检索闭环：内容被写入后，Agent 能经由 MCP 搜到相关 chunk，并在需要时读取完整文档。

支持的输入仅限：

1. 直接文本
2. URL
3. `.md` / `.txt` 文件

V0.1 暂不支持 PDF、图片、OCR、reranker、复杂 metadata 过滤和多索引。

PostgreSQL 仅用于 RSS 后续接入的原始数据和处理状态，不参与本版搜索路径；检索数据仍只存储在 Elasticsearch 的 `knowledge_chunks`。

## 2. 模块与调用链

```text
ingest()
  -> parse()
  -> normalize()
  -> hash()
  -> chunk()
  -> embed()
  -> index()
```

建议目录：

```text
src/
├── ingest/
│   ├── ingest.controller.ts
│   ├── ingest.service.ts
│   ├── parsers/
│   └── chunker.ts
├── embedding/embedding.service.ts
├── elasticsearch/elasticsearch.service.ts
├── search/search.service.ts
├── documents/documents.service.ts
├── postgres/
│   ├── migrations/
│   └── postgres.service.ts
├── rss/
│   ├── rss.controller.ts
│   ├── rss.repository.ts
│   ├── rss.scheduler.ts
│   └── rss.service.ts
└── mcp/
    ├── mcp.http.ts
    └── mcp.server.ts
```

URL 正文抽取使用成熟库；它的职责是取得页面主内容，之后仍经过统一的 normalize、chunk 和索引流程。

## 3. 存储模型

V0.1 只使用一个 Elasticsearch index：`knowledge_chunks`。一条记录代表一个 chunk。

```ts
interface KnowledgeChunk {
  id: string
  documentId: string
  chunkIndex: number

  sourceType: 'text' | 'url' | 'file'
  source: string

  title?: string
  url?: string

  content: string
  contentHash: string
  createdAt: string

  vector: number[]
}
```

### 身份与去重

- `contentHash`：对 normalize 后的**完整文档内容**计算哈希，用于判断内容是否已入库。
- `documentId`：文档稳定身份。URL 文档以规范化 URL 派生；文本和文件在首次写入时生成并返回。
- 若已存在相同 `contentHash`，不再创建新的 chunks。
- 若同一规范化 URL 的内容变化，先删除该 `documentId` 的所有 chunks，再按同一 `documentId` 重新切片、向量化、写入。
- 单个 chunk 的 `id` 应可稳定推导，例如 `${documentId}:${chunkIndex}`。

## 4. Ingest API

### `POST /ingest/text`

```json
{
  "title": "LangGraph Notes",
  "content": "...",
  "source": "manual"
}
```

### `POST /ingest/url`

```json
{
  "url": "https://example.com/article"
}
```

服务端依次 fetch、抽取正文、normalize、chunk、embedding、写入 ES。

### `POST /ingest/file`

使用 multipart 上传，仅接受 `.md` 与 `.txt`。服务端读取文本后走与直接文本相同的后续管线。

### `DELETE /documents/:documentId`

删除该 document 的所有 chunks，完成文档生命周期的删除操作。

## 5. 搜索

### `POST /search`

```json
{
  "query": "LangGraph 的状态管理有什么问题？",
  "limit": 5
}
```

搜索并行取得：

- `content` 上的 BM25 结果
- query embedding 驱动的 KNN vector 结果

按 document/chunk id 合并候选，缺失的分数按 `0` 处理，并使用以下初始融合公式排序：

```ts
finalScore = bm25Score * 0.4 + vectorScore * 0.6
```

ES 返回的两个分数需要先在各自候选集合内归一化到同一范围后再融合，避免不同查询或检索类型的原始 `_score` 不可比。V0.1 不使用 reranker。

ES 先返回至少 `limit × 20` 个 chunk 候选（最少 100 个）。融合后按分数排序，再按 `documentId` 去重，仅保留每个文档的最佳 chunk；因此 `/search` 和 `search_knowledge` 的 `limit` 表示最多返回多少个不同文档，而非多少个 chunks。

## 6. Embedding Provider

业务层只依赖以下接口：

```ts
interface EmbeddingProvider {
  embed(texts: string[], textType?: 'document' | 'query'): Promise<number[][]>
}
```

实现支持 OpenAI-compatible 与 DashScope 原生 API，配置写入应用工作目录下的 `config/.env`：

```text
EMBEDDING_BASE_URL=
EMBEDDING_API_KEY=
EMBEDDING_MODEL=
EMBEDDING_DIMENSIONS=
EMBEDDING_PROVIDER=dashscope | openai
DASHSCOPE_API_KEY=
DASHSCOPE_EMBEDDING_URL=
```

`EMBEDDING_DIMENSIONS` 必须与 ES `vector` 字段维度一致。Qwen `qwen3.7-text-embedding-flash` 建议以默认 1024 维启动；DashScope adapter 在入库时使用 `text_type=document`、搜索时使用 `text_type=query`。更换 OpenAI、Qwen、本地或第三方兼容服务时，不应修改 ingest/search 业务逻辑。

## 7. Chunk 策略

初始参数：chunk size 为 800–1200 字符，overlap 为 100–150 字符。切分优先级：

```text
标题 → 段落 → 长度兜底切割
```

每个 chunk 保留原文标题与来源 metadata。先以稳定、可测试的策略运行，评测数据证明需要时再调整。

## 8. MCP Tools

MCP 作为服务端 Streamable HTTP endpoint 暴露在 `POST/GET/DELETE /mcp`，与 API 进程共同部署；客户端只配置服务 URL，不需要本地命令或工作目录。

部署到公网时必须在 `/mcp` 前配置 HTTPS 和认证（例如 API Gateway 或反向代理）。当前应用不内建身份认证，不能将未保护的 `/mcp` 暴露到公网。

### `search_knowledge`

```ts
search_knowledge({ query: string, limit?: number })
```

调用搜索服务，返回 `title`、`content`、`source`、`url`、`documentId`、`score`。

### `get_document`

```ts
get_document({ documentId: string })
```

返回指定文档的全部 chunks，按 `chunkIndex` 排序，用于 Agent 在搜索命中后获取完整上下文。

### `list_recent`

```ts
list_recent({ limit?: number })
```

按文档创建时间倒序返回最近文档；结果按 `documentId` 去重，避免同一文档的多个 chunks 重复出现。

## 9. RSS 同步（Implemented）

RSS 不直接进入 Elasticsearch。`rss_feeds` 保存订阅源及 ETag/Last-Modified 抓取状态，`rss_items` 保存原始条目、解析状态和最终 `document_id`；唯一键 `(feed_id, guid)` 防止重复条目。

```text
POST /rss/feeds
  → 创建订阅源
POST /rss/feeds/:id/sync
  → 抓取 RSS/Atom，并把新旧条目 upsert 为 PostgreSQL pending 项
POST /rss/process
  → 领取 pending 项，抓取文章正文（或使用 RSS 正文），调用既有 ingest 管线
  → RSS 正文优先入库；正文不足时抓取 article URL 作为增强
  → 回写 indexed_rss / indexed_fulltext / skipped / failed 与 document_id
```

同步使用条件请求头 `If-None-Match` 和 `If-Modified-Since`；响应为 304 时不会重复解析。处理领取使用 `FOR UPDATE SKIP LOCKED`，以允许后续部署多个 worker 而不重复消费。RSS 正文达到最小可用长度时优先索引；网页正文抓取仅作为 RSS 内容不足时的增强，因此单个网页的 403 不会使含正文的条目失败。

API 进程内的 scheduler 会在启动时运行一次，并按 `RSS_SYNC_INTERVAL_MINUTES` 周期同步所有 `enabled` feed，再处理 `RSS_PROCESS_BATCH_SIZE` 条 pending items。设置 `RSS_SCHEDULER_ENABLED=false` 可关闭它；`PATCH /rss/feeds/:id` 可单独启停 feed。该实现适合单实例 MVP；生产级多实例调度应改为外部 scheduler 或基于 PostgreSQL 的租约。

### RSS API 与状态

| API | 行为 |
|---|---|
| `POST /rss/feeds` | 创建 RSS/Atom feed，返回 `id` |
| `PATCH /rss/feeds/:id` | 设置 `enabled`，启用或暂停自动同步 |
| `GET /rss/feeds` | 列出 feeds 与同步元数据 |
| `DELETE /rss/feeds/:id` | 删除 feed 及其条目 |
| `POST /rss/feeds/:id/sync` | 抓取 feed 并将条目 upsert 到 PostgreSQL |
| `POST /rss/process` | 领取并处理 `pending` 条目，写入 ES |
| `POST /rss/items/:id/retry` | 将失败条目重置为 `pending` |

`rss_items.processing_status` 的终态语义：

| 状态 | 含义 |
|---|---|
| `indexed_rss` | RSS `content` / `content:encoded` 正文直接进入 ES |
| `indexed_fulltext` | RSS 正文不足，成功抓取 article URL 正文后进入 ES |
| `skipped` | 内容哈希已存在，不重复写入 ES |
| `failed` | RSS 无可用正文，且 article URL 也无法处理 |

## 10. 文档级混合检索（Implemented）

搜索的内部召回单位仍是 chunk，但 API/MCP 返回单位是 document：

```text
query
  ↓
BM25 + KNN 各取 max(limit × 20, 100) 个 chunk 候选
  ↓
分数归一化并按 0.4 / 0.6 融合
  ↓
按 documentId 保留最高分 chunk
  ↓
最多返回 limit 个不同文档
```

此规则避免单篇长文的多个高分 chunks 占满 Top K；返回项中的 `content` 是该文档的最佳匹配 chunk，完整上下文由 MCP 的 `get_document` 获取。

## 11. 最小评测

准备 20 篇文章、20 个问题，每个问题标注 `expected_document_id`。每题执行搜索并检查 expected document 是否出现在 Top K 中，只计算：

```text
Hit@1
Hit@3
Hit@5
```

例：20 个问题中 Top 5 命中 19 个，则 `Hit@5 = 95%`。

## 12. MVP 验收标准

- 文本可入库。
- URL 可入库。
- Markdown/TXT 可入库。
- 重复内容不会重复存储。
- MCP 可以检索并返回正确资料。
- 20 条评测问题输出 Hit@1、Hit@3、Hit@5，并记录可接受的 Hit@5 基线。

## 13. 部署运行约定

服务通过 `npm run start` 启动，HTTP API、远程 MCP 和 RSS scheduler 均在同一进程中运行。部署配置仅从应用工作目录下的 `config/.env` 读取，应用不会读取或覆盖系统环境变量：

```text
PORT=
ELASTICSEARCH_NODE=
ELASTICSEARCH_USERNAME=
ELASTICSEARCH_PASSWORD=
DATABASE_URL=
EMBEDDING_PROVIDER=dashscope | openai
EMBEDDING_MODEL=
EMBEDDING_DIMENSIONS=
DASHSCOPE_API_KEY=
RSS_SCHEDULER_ENABLED=true | false
RSS_SYNC_INTERVAL_MINUTES=
RSS_PROCESS_BATCH_SIZE=
```

请以仓库中的 `config/.env.example` 作为模板创建该文件。容器部署时，将宿主机保存的配置目录挂载到应用的 `config/` 目录，例如：

```yaml
volumes:
  - ./config:/app/config:ro
```

其中 `/app` 是容器内应用的工作目录；请按实际镜像中的工作目录调整。挂载文件中应包含 `config/.env`，且不得将密钥提交到代码仓库。

`npm run db:migrate` 可重复执行，负责创建目标数据库（账号具备 `CREATEDB` 权限时）并按顺序应用 schema migrations。服务端 MCP URL 为 `https://<host>/mcp`，不依赖任何本地目录。

### Health check 与自动部署

`GET /health` 不访问外部依赖；应用已完成启动阶段的 Elasticsearch index 初始化后，它返回 HTTP `200` ，统一 Result 的 `data` 为 `{ "ok": true }`。可将该端点用于容器外的发布后验证或反向代理健康检查。

`.github/workflows/deploy.yml` 仅在 `master` 的 `CI` 工作流成功后运行。它要求目标服务器上的 GitHub self-hosted runner 具有 `self-hosted`、`linux`、`production` 标签以及 Docker Compose 权限。部署只运行 Mneme API，不会创建 Elasticsearch 或 PostgreSQL 容器。它会将服务器上 Git 忽略的 `/opt/apps/mneme/config/.env` 目录只读挂载进容器；其中 `ELASTICSEARCH_NODE` 和 `DATABASE_URL` 必须使用共享服务的网络可达 DNS 名称或内网 IP。流程为：执行 `db:migrate` → `docker compose up -d --build api` → `curl --fail http://127.0.0.1:3010/health`。Compose 同时将该端点配置为 API 容器的 Docker healthcheck。

当前 REST 传输层采用统一 Result 封装，以上业务数据形状位于 `data` 下，具体响应与状态码以 [接口文档](../reference/api.md) 和 [Result 与异常管理](../reference/result.md) 为准。
