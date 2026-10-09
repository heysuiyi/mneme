# Mneme Retrieval Runtime：V2 最小架构

状态：**核心能力已 Implemented**。本文记录已落地的 RSS 更新、版本管理、简单时间控制与检索模式设计，也保留尚未建设的边界。现行 HTTP/MCP 契约见 [api.md](../reference/api.md)，验证与后续评测见 [交付计划](../plans/retrieval-runtime-plan.md)。

## 1. 本阶段要解决什么

保留四个判断：文档身份与内容版本分开，发布时间与系统接收时间分开，检索模式与证据深度分开，HTTP/MCP 共用 Retrieval Runtime。

本阶段先让同一 RSS 条目的更新可被重新处理、同一文档的新旧内容可被区分、搜索默认返回当前版本。这里的 current 只表示“该来源最新成功入库的版本”，不表示系统证明了内容仍然正确。新文章也不能自动宣告其他来源的文章作废。

| 原始缺口 | 已交付的最小改动 |
|---|---|
| publishedAt 写入 RSS 表后没有进入处理和检索链路 | 从 repository、service、ingest 一直传到 Document 与 chunks |
| 同 guid 的内容更新后不再进入 pending | 比较输入内容，发生变化后重新排队 |
| RSS 正文按 text 随机生成 ID，文章 URL 丢失 | 用稳定 sourceKey 确定 documentId，并保留 canonicalUrl |
| 全局 contentHash 命中直接复用其他来源 documentId | 改为同 sourceKey 内判断内容是否变化，保留不同来源 |
| hybrid 固定 0.4/0.6 | 提供 balanced/exact/explore 策略，balanced 默认 |

准确描述现状：直接 URL 入库已经按规范化 URL 派生 ID；真正缺失的是 RSS 正文路径及各入口之间统一的身份规则，不能把现有 URL 行为描述为全随机。

## 2. 简单 Document 模型

```ts
interface Document {
  documentId: string;      // 同一来源的逻辑身份，跨版本不变
  sourceType: 'rss' | 'url' | 'text' | 'file';
  sourceKey: string;
  canonicalUrl?: string;
  title?: string;
  publishedAt: string | null;
  updatedAt: string | null;
  ingestedAt: string;
  contentHash: string;
  version: number;
  activeChunkingVersion: number;
  current: boolean;
}
```

Document 每个内容版本一条记录，`(documentId, version)` 唯一，每个 documentId 最多一个 current=true。规范化全文保存在 PG，ES 保存可重建的检索投影。chunks 增加 `documentId/version/chunkingVersion/headingPath`，ID 为 `${documentId}:${version}:${chunkingVersion}:${chunkIndex}`。

PG 中的 current/version 是简单的当前版本依据，ES 是检索投影。搜索在返回前批量核对命中文档的当前 version，避免 ES 非原子的分块更新导致新旧混排；没有通过检查的旧版本不能补回结果。这里不增加历史时点查询或跨库快照承诺。

### 切片版本与访问时升级

切片算法版本独立于正文版本。新文档直接使用当前切片版本；旧 chunk 缺少 `chunkingVersion` 时按版本 1 处理。搜索只接受与 `activeChunkingVersion` 相符的 chunk，命中旧版本时本次仍返回已读取结果，并按 `(documentId, documentVersion, targetChunkingVersion)` 幂等提交后台升级任务。

升级以整篇文档为单位：读取规范化全文；旧数据没有全文时从旧 chunks 重建并核对 `contentHash`；重新切片和 embedding；完整写入新版本 chunks；再次确认正文版本与活动切片版本未变化；最后发布新的 `activeChunkingVersion` 并清理旧 chunks。构建或校验失败时旧版本继续可用，失败任务不会被每次查询自动重复提交。

### 稳定身份规则

- RSS：sourceKey 优先使用 `rss:<feedId>:<guid>`，缺 guid 时用 feedId 加 canonicalUrl；没有稳定 guid 或链接的条目先跳过并记录原因，不用 feed 列表序号当身份。
- URL：sourceKey 使用规范化 URL，保留当前去 fragment 的规则，不随意删除 query 参数。
- 文本/文件：创建时生成 ID；要表达更新时显式提交 documentId 或 sourceKey，不能仅凭标题或文件名判断同一文档。
- documentId 由带来源类型的 sourceKey 稳定派生，已有 URL documentId 在迁移时保留，避免引用失效。
- 不同 feed 转载同文：保留各自来源；同文同 hash 不足以证明是同一文档。首期接受少量重复存储，不新增内容复用基础设施。

### 去重和更新

```text
同 sourceKey
    ├─ contentHash 相同 → 忽略正文处理，不生成新版本
    └─ contentHash 不同 → version + 1，成功后成为 current
不同 sourceKey
    └─ 保留独立文档与来源，即使 contentHash 相同
```

同 hash 不重做切片和向量。若只补齐标题或时间，可更新相应元数据并同步索引，不增加内容版本；本阶段不保存元数据修改历史。ingestedAt 保留该内容版本首次收到的时间，不因为重复轮询刷新。A→B→A 是三个内容版本，不把最后一个 A 当成第一次 A。

## 3. 先跑通 RSS 更新

1. 同步 feed 时保存稳定 sourceKey、文章 URL、publishedAt，以及来源明确提供的 updatedAt。不要把数据库行更新时间当来源更新时间。
2. 检测到同条目输入变化后重新设为 pending；相同输入保持原状态。已有失败重试流程继续使用。
3. worker 领取输入快照，完成正文规范化后，按同 sourceKey 的当前 contentHash 判断忽略还是新版本。
4. 先完成新版本向量与全部 chunks 写入，再把 documents 中旧版本 current=false、新版本 current=true，在一个 PG 事务中切换。禁止先删旧 chunks 再调用 embedding。
5. 任一写入失败，旧 current 保持可用；重试同一待写版本。搜索只返回与 PG current version 相符的命中，未完成或遗留写入不对外可见。

首期按同文档串行处理，保留数据库唯一约束兜底，不设计多 worker 编排。若同步期间输入再次变化，完成任务时仅在输入仍与领取快照一致时标记完成，否则保留 pending，下一轮继续处理。重启恢复遗留 processing 时也先恢复为可重试任务；这些是防漏更新措施，不增加事件日志系统。

先保留旧版本，不开放历史检索接口；存储清理策略根据实际量另定。保留旧版本用于失败保护与排查，不代表提供完整知识历史重建能力。

仅靠 RSS 能检测 feed 中实际出现的变更：若文章网页更新但 feed 未变化，或条目已从 feed 移除，当前轮询不保证发现。先明确这一覆盖边界，不新增全站重抓系统。

## 4. 三个时间字段

| 字段 | 含义 | 缺失处理 |
|---|---|---|
| publishedAt | 来源什么时候发布 | null，不用入库时间冒充 |
| updatedAt | 来源明确声明什么时候更新 | null，不用轮询或数据库更新时间冒充 |
| ingestedAt | Mneme 什么时候收到这个内容版本 | 系统生成 |

检索参数仅保留：

```ts
time?: {
  from?: string;
  to?: string;
  preferRecent?: boolean; // 默认 true
}
```

- from/to 固定过滤 publishedAt，范围 `[from, to)`；单边可省略，必须带时区。非法或反向区间返回中文参数错误。
- 传入时间范围时 publishedAt 未知的文档不匹配；未传范围时仍可检索。结果保留 null，调用方可以识别未知时间。
- preferRecent 默认 true，只是相关性之后的轻量新鲜度偏好，不放宽时间范围，也不替代相关性。
- 新鲜度参考合法 updatedAt，否则 publishedAt；均未知时不给时间加分，不使用 ingestedAt 让旧文章看起来很新。未来或明显异常日期不获得额外加分。
- 显式 preferRecent=false 可关闭新鲜度偏好；exact 也必须先满足精确条件，不能用时间加分选入不匹配项。

没有 asOf、validAt 或“何时正式失效”的参数。本阶段只能说某版本已被同来源新版本替换，不能推断知识的业务有效区间。

## 5. 检索模式与深度独立

| mode | 用途 | 行为 |
|---|---|---|
| balanced（默认） | 常规知识查询 | 词法与语义混合；先保留现有 0.4/0.6 作为基线，再据小样本评测调整 |
| exact | 明确错误码、版本名称、专名、配置项、短语 | 词法或短语约束优先，不用语义相似结果替代精确条件；不依赖 embedding |
| explore | 调研、主题扩展、多来源材料 | 相对提高语义候选覆盖，结果按文档组织，避免同文重复片段占满名额 |

“希望回答准确”不是 exact 模式的选择依据：

- `GPT-6 Astra 有哪些能力`：普通知识问题，默认 balanced。
- `ECONNRESET`、`GPT-5.6 Sol`、`reasoning_effort=max`：更适合 exact。
- `比较不同检索策略的适用场景`：适合 explore。

由调用方显式指定 mode，不做自动意图分类，不看到产品名就切换 exact。exact 首期将 query 作为完整短语或标识核验；要“某个错误码的解决方案”，可先以该错误码检索，再读取证据。短语规范化规则要固定，不声称 BM25 自身等于原文精确匹配。

```ts
depth?: 'snippet' | 'context'; // 默认 snippet
```

snippet 返回命中片段；context 补充同版本相邻片段，设定每文档和总字符上限。更多正文仍通过 get_document 获取。depth 不改变召回策略；balanced 也能需要深入上下文，exact 也可以只取片段。

首期不同时引入 RRF、reranker、查询扩写、MMR 等新算法。先比较三个模式是否解决实际查询差异；后续算法由失败样例推动。

## 6. 一个共用 Runtime

```mermaid
flowchart LR
  HTTP[HTTP search] --> R[RetrievalRuntime]
  MCP[MCP search_knowledge] --> R
  R --> P[模式与时间条件]
  P --> S[ES 召回]
  S --> V[当前版本检查]
  V --> E[排序与证据深度]
  E --> O[结果与日志]
```

默认 Runtime 由 `src/modules/retrieval/search.service.ts` 实现 Retriever 契约，核心统一转发 SearchRequest。HTTP 与 MCP 共用该入口，不各自实现模式判断；模块组装见 [核心模块架构](./core-modules.md)。

词法和向量分支必须使用相同时间约束；向量侧使用过滤后的候选召回，不能只拿到 Top K 后才丢掉全部过期项。当前版本检查仍在返回前执行；候选不足可有限扩充，不能取消过滤补足结果。

请求示例（已实现）：

```json
{
  "query": "GPT-6 Astra 有哪些能力",
  "mode": "balanced",
  "time": {
    "from": "2026-08-01T00:00:00+08:00",
    "to": "2026-09-06T00:00:00+08:00",
    "preferRecent": true
  },
  "depth": "context",
  "limit": 5
}
```

保持现有三个工具：

- search_knowledge：增加可选 mode/time/depth；不传时 balanced + preferRecent=true + snippet。每个结果补充 version、三个时间字段和来源；不另起一套复杂 v2 传输协议。
- get_document：按 documentId 取 current 版本，可选 version 用于读取刚才命中的内容；只作为固定版本读取，不提供历史时间查询。返回正文 DTO，不输出向量；过长时明确截断。
- list_recent：按文档而非 chunk 取样，默认按 ingestedAt 列最近入库的 current 文档；“最近入库”与搜索的“来源较新”明确区分。

HTTP 继续用 Result，MCP 保留 content 协议外层。新增字段是加法变更；默认更偏新以及改成只查 current 会影响排序，发布时应说明并跑回归，不声称排序完全兼容。

无匹配返回成功空结果；上游失败沿用中文 AppError。首期不自动静默降级：exact 本来不需要向量，balanced/explore 的必要依赖失败则明确报错。

## 7. 最小可观察、可评测

复用现有 requestId/operationId，增加 mode、depth、durationMs、candidateCount、returnedCount、currentVersionFilteredCount 等结构化字段，并更新 logger 白名单。记录模式与检索耗时即可起步，不增加 catalogSequence、跨库快照或新的 trace 存储系统。查询正文和向量仍不写日志。

评测先用少量人工样例回答三个问题：更新后能否找到新版、时间范围是否有效、三个模式是否符合查询意图。保留现有 0.4/0.6 基线做对照，不能只因为增加了模式就宣布质量提高。详细样例见 [交付计划](../plans/retrieval-runtime-plan.md)。

## 8. 范围与迁移

本阶段不建设 validity_assertions、knownFrom/knownTo、validFrom/validTo、activationSequence/catalogSequence、content_blobs、复杂 revision_visibility、事务 outbox、索引 generation 系统或签名游标。当前没有可靠的业务失效声明来源，不为假设中的能力建立基础设施。

本次实施已为现有文档回填 `version=1/current=true`，并保留已有 `documentId`；旧 `createdAt` 可作为带迁移说明的 `ingestedAt`，`publishedAt` 只从可关联 RSS 元数据补齐。无法可靠关联的来源保持未知，不强行合并文档。索引字段迁移保持一次性处理，不扩展为常驻索引代次平台。

迁移会核对 RSS item 与旧 `documentId` 的映射，让后续同 `sourceKey` 更新继续使用旧身份。已经被全局去重吞掉的来源需要从 RSS 原始记录重新处理恢复；已删除的旧正文无法凭空恢复。后续升级仍应先备份现有索引和 RSS 数据，并在验证环境验收后部署。
