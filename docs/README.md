# Mneme 文档

本目录记录 Mneme 的产品边界、现行设计契约和实施验收标准。当前项目处于 **V0.1 MVP（部分 Implemented）** 阶段；除非代码和测试已经验证，否则本文档不代表功能已实现。

## 项目目标

Mneme 是一个面向 Agent 的最小知识检索闭环：将文本、URL 或 Markdown/TXT 文件写入 Elasticsearch，由 Agent 通过 MCP 搜索并取回资料。

```text
Text / URL / Markdown
        ↓
     Ingest API
        ↓
 normalize + hash
        ↓
      chunk
        ↓
    embedding
        ↓
 Elasticsearch
        ↓
   hybrid search
        ↓
       MCP
```

它不是通用“知识库平台”。V0.1 不包括权限、多租户、复杂工作流、PDF、网页抓取规则自研、reranker 或管理界面。

## 从这里开始

| 文档 | 内容 |
|---|---|
| [V0.1 MVP 架构与契约](./mvp-architecture.md) | 输入、数据模型、API、MCP、检索、去重、评测与验收标准 |
| [接口文档](./api.md) | 当前 HTTP API、RSS 管理接口、错误约定与 MCP Streamable HTTP 用法 |
| [日志管理](./logging.md) | 日志契约、HTTP/MCP/RSS 关联、容器轮转、查询与后续采集规划 |
| [Retrieval Runtime 架构（Proposed）](./retrieval-runtime.md) | 稳定身份、RSS 更新、三个时间字段与检索模式 |
| [Runtime 交付计划与评测（Proposed）](./retrieval-runtime-plan.md) | 更新闭环优先的三步交付、必要测试与小型评测 |

## 配置与部署

应用只读取工作目录内的 `config/.env`，不使用系统环境变量。以 `config/.env.example` 创建本地配置；部署到容器时，将包含 `.env` 的宿主机 `config/` 目录以只读方式挂载到应用的 `config/` 目录。详细字段和挂载示例见 [部署运行约定](./mvp-architecture.md#13-部署运行约定)。

## 当前实施状态

| 能力 | 状态 | 说明 |
|---|---|---|
| 文本 / URL / Markdown-TXT 入库 | Implemented | 统一规范化、哈希去重、切片、向量化和 ES 写入 |
| DashScope Embedding | Implemented | 默认 `qwen3.7-text-embedding-flash`，1024 维；入库/检索分别使用 document/query 模式 |
| Elasticsearch 混合检索 | Implemented | BM25 + KNN 融合；按 documentId 去重返回结果 |
| 服务端 MCP Tools | Implemented | `/mcp` Streamable HTTP endpoint；提供 `search_knowledge`、`get_document`、`list_recent` |
| PostgreSQL RSS 持久层 | Implemented | feed、原始条目、处理状态与迁移记录 |
| RSS 同步、处理与自动调度 | Implemented | RSS/Atom → PostgreSQL → ES；启动即执行、全局间隔调度、按 feed 启停 |
| Hit@K 评测集 | Pending | 需准备 20 篇文章、20 个带 expected document 的问题 |
| 日志基础框架 | Implemented | JSON、级别、安全元数据、HTTP/MCP/RSS 关联与 Docker 轮转；集中采集/告警仍为 Proposed |
| Retrieval Runtime | Proposed | 已收敛为 RSS 更新、简单时间过滤与检索模式，代码尚未实现 |

## 最近完成的任务

1. 接入 PostgreSQL：`rss_feeds`、`rss_items` 与可重复执行的迁移机制。
2. 实现 RSS/Atom 的 feed 管理、条件抓取（ETag / Last-Modified）、GUID 去重和 pending worker。
3. 将 RSS 处理改为“RSS 正文优先，网页抓取增强”：网页 403 不会使已有 RSS 正文的条目失败。
4. 将搜索结果从 chunk 级改为 document 级：扩大候选池后按 `documentId` 去重，避免一篇长文占满 Top K。
5. 将 MCP 从本地 stdio 收敛为服务端 Streamable HTTP endpoint，部署时客户端仅需配置 `/mcp` URL。
6. 加入进程内 RSS 自动调度：同步 enabled feed 并消费 pending 条目。

## 文档维护规则

- 已实现行为以代码和测试为准；规划内容必须标记 `Proposed`。
- 改动 API、ES mapping、数据去重语义或 MCP 返回格式时，同步更新专题文档。
- V0.1 范围外能力先作为提案记录，不能隐式扩张 MVP 边界。

## 响应与异常契约

[Result 与异常管理](./result.md) 说明统一响应、中文错误码、异常分层和客户端迁移方式；接口实例见 [接口文档](./api.md)。

本轮已完成的检索修复、部署步骤与验证边界见 [检索修复说明](./retrieval-fixes.md)。
