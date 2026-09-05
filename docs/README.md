# Mneme 文档

本目录记录 Mneme 的产品边界、现行设计契约和实施验收标准。当前项目处于 **V0.1 MVP（Proposed）** 阶段；除非代码和测试已经验证，否则本文档不代表功能已实现。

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

## 文档维护规则

- 已实现行为以代码和测试为准；规划内容必须标记 `Proposed`。
- 改动 API、ES mapping、数据去重语义或 MCP 返回格式时，同步更新专题文档。
- V0.1 范围外能力先作为提案记录，不能隐式扩张 MVP 边界。
