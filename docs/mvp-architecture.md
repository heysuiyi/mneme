# V0.1 MVP 架构与契约

> 状态：**Proposed**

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
└── mcp/mcp.server.ts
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
  embed(texts: string[]): Promise<number[][]>
}
```

实现支持 OpenAI-compatible 与 DashScope 原生 API，配置来自环境变量：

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

同步使用条件请求头 `If-None-Match` 和 `If-Modified-Since`；响应为 304 时不会重复解析。处理领取使用 `FOR UPDATE SKIP LOCKED`，以允许后续部署多个 worker 而不重复消费。RSS 正文达到最小可用长度时优先索引；网页正文抓取仅作为 RSS 内容不足时的增强，因此单个网页的 403 不会使含正文的条目失败。第一版只有手动同步接口，不含定时调度。

## 10. 最小评测

准备 20 篇文章、20 个问题，每个问题标注 `expected_document_id`。每题执行搜索并检查 expected document 是否出现在 Top K 中，只计算：

```text
Hit@1
Hit@3
Hit@5
```

例：20 个问题中 Top 5 命中 19 个，则 `Hit@5 = 95%`。

## 11. MVP 验收标准

- 文本可入库。
- URL 可入库。
- Markdown/TXT 可入库。
- 重复内容不会重复存储。
- MCP 可以检索并返回正确资料。
- 20 条评测问题输出 Hit@1、Hit@3、Hit@5，并记录可接受的 Hit@5 基线。
