# 源码阅读入口

项目围绕两条流程组织：**统一输入 → 处理 → 保存**，以及**检索已保存的数据**。原始内容的提取、清洗与规范化属于输入阶段。

```text
src/
├── core/                  核心契约与流程编排
├── modules/               具体能力实现
│   ├── inputs/            文本、文件、网页整理，以及 RSS 采集与调度
│   ├── processing/        切片与 Embedding
│   ├── storage/           文档生命周期、PostgreSQL 与 Elasticsearch
│   └── retrieval/         混合检索、排序与上下文组装
├── interfaces/            对外接口
│   ├── http/              HTTP 路由、控制器与协议错误转换
│   └── mcp/               MCP 工具与传输适配
├── runtime/               应用组装、配置、启动、维护任务与运行支撑
├── shared/                公共错误与哈希等小型工具
└── main.ts                进程入口
```

## 先看哪里

1. [core/contracts.ts](./core/contracts.ts)：输入是什么，处理、保存和检索各自承诺什么。
2. [core/knowledge.ts](./core/knowledge.ts)：核心如何串起这些接口。
3. [runtime/app.ts](./runtime/app.ts)：具体模块如何实例化并注入核心。
4. 按需进入下表中的实现，无需先读数据库客户端或所有控制器。

## 修改功能去哪里

| 要做的事 | 入口 |
|---|---|
| 调整正文整理、来源身份 | [modules/inputs/prepare.ts](./modules/inputs/prepare.ts) |
| 调整网页解析 | [modules/inputs/url.ts](./modules/inputs/url.ts) |
| 调整 RSS 采集、消费与调度 | [modules/inputs/rss/](./modules/inputs/rss/) |
| 调整切片或向量化 | [modules/processing/default-processor.ts](./modules/processing/default-processor.ts) |
| 预算分段算法与边界评分 | [modules/processing/budget-processor.ts](./modules/processing/budget-processor.ts)、[算法说明](../docs/architecture/budget-chunking.md) |
| 调整查重、版本发布、文档读写 | [modules/storage/knowledge-store.ts](./modules/storage/knowledge-store.ts) |
| 调整检索与排序 | [modules/retrieval/search.service.ts](./modules/retrieval/search.service.ts) |
| 调整 HTTP 或 MCP 契约 | [interfaces/](./interfaces/) |
| 调整回填、重解析、历史版本清理 | [runtime/maintenance/](./runtime/maintenance/) |

测试与被测模块放在一起。数据库迁移位于 `modules/storage/postgres/migrations/`，通过项目根目录的 `npm run db:migrate` 执行。

核心只依赖契约，不选择来源解析器、不加载配置、不创建数据库或模型客户端。`modules` 中是当前的配套实现；替换存储时需同时检查检索对版本状态的依赖。运行配置与实例组装集中在 `runtime`，公共工具保持小范围职责。

更多边界与写入时序见 [核心模块架构](../docs/architecture/core-modules.md)。
