# Mneme 文档

本目录记录 Mneme 的产品边界、现行设计契约和实施验收标准。当前项目处于 **V0.1 MVP（部分 Implemented）** 阶段；除非代码和测试已经验证，否则本文档不代表功能已实现。

## 项目目标

Mneme 是一个面向 Agent 的最小知识检索闭环：将文本、URL 或 Markdown/TXT 文件写入 Elasticsearch，由 Agent 通过 MCP 搜索并取回资料。

```text
原始输入 → 输入阶段整理 → 统一输入
                            ↓
                  核心调用处理与保存模块
                            ↓
                      已保存的知识
                            ↓
                      核心调用检索模块
                            ↓
                        HTTP / MCP
```

它不是通用“知识库平台”。V0.1 不包括权限、多租户、复杂工作流、PDF、网页抓取规则自研、reranker 或管理界面。

## 文档目录

| 文档 | 内容 |
|---|---|
| [架构设计](./architecture/) | 系统契约、检索运行时设计与能力边界 |
| [接口参考](./reference/) | HTTP/MCP API、Result 响应与错误码规范 |
| [运维说明](./operations/) | 日志、部署、数据迁移与检索修复 |
| [计划与评测](./plans/) | 已交付能力的验证范围与后续评测 |

### 快速入口

- [核心模块架构](./architecture/core-modules.md)
- [核心模块化重构记录](./plans/core-refactor-plan.md)
- [V0.1 MVP 架构与契约](./architecture/mvp-architecture.md)
- [接口文档](./reference/api.md)
- [检索修复与部署说明](./operations/retrieval-fixes.md)

## 配置与部署

应用只读取工作目录内的 `config/.env`，不使用系统环境变量。以 `config/.env.example` 创建本地配置；部署到容器时，将包含 `.env` 的宿主机 `config/` 目录以只读方式挂载到应用的 `config/` 目录。详细字段和挂载示例见 [部署运行约定](./architecture/mvp-architecture.md#13-部署运行约定)。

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
| Retrieval Runtime 核心能力 | Implemented | 文档版本/current 标记、RSS 更新重处理、时间过滤、检索模式、上下文深度及 HTTP/MCP 共用检索路径已实现；小型质量评测仍待准备 |

## 最近完成的任务

核心模块化重构已落地，见 [模块边界与代码入口](./architecture/core-modules.md)。

1. 接入 PostgreSQL：`rss_feeds`、`rss_items` 与可重复执行的迁移机制。
2. 实现 RSS/Atom 的 feed 管理、条件抓取（ETag / Last-Modified）、GUID 去重和 pending worker。
3. 将 RSS 处理改为“RSS 正文优先，网页抓取增强”：网页 403 不会使已有 RSS 正文的条目失败。
4. 将搜索结果从 chunk 级改为 document 级：扩大候选池后按 `documentId` 去重，避免一篇长文占满 Top K。
5. 将 MCP 从本地 stdio 收敛为服务端 Streamable HTTP endpoint，部署时客户端仅需配置 `/mcp` URL。
6. 加入进程内 RSS 自动调度：同步 enabled feed 并消费 pending 条目。
7. 实现文档版本与软删除、RSS 条目内容变更重处理，以及 `mode`、`depth`、`time` 检索参数；HTTP 与 MCP 已同步支持。

## 文档维护规则

- 已实现行为以代码和测试为准；规划内容必须标记 `Proposed`。
- 改动 API、ES mapping、数据去重语义或 MCP 返回格式时，同步更新专题文档。
- V0.1 范围外能力先作为提案记录，不能隐式扩张 MVP 边界。

## 响应与异常契约

[Result 与异常管理](./reference/result.md) 说明统一响应、中文错误码、异常分层和客户端迁移方式；接口实例见 [接口文档](./reference/api.md)。

本轮已完成的检索修复、部署步骤与验证边界见 [检索修复说明](./operations/retrieval-fixes.md)。
