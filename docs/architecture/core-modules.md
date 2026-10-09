# 核心与模块边界

状态：**代码已实现，本地构建和回归验证完成；真实 PG/ES 联调尚未执行**。重构过程及验证边界见 [实施方案](../plans/core-refactor-plan.md)。

## 两条核心流程

```text
写入：统一输入 → 处理 → 保存
读取：检索请求 → 检索已保存的数据 → 返回结果
```

输入阶段先完成“原始输入 → 整理 → 干净内容”，再调用核心。正文提取、HTML 清洗、换行和空白规范化归输入模块；Processor 负责切片与向量化。核心不根据来源类型选择解析器，也不在内部重新整理正文。

## 代码入口

源码顶层按 `core`、`modules`、`interfaces`、`runtime`、`shared` 归组。先看核心契约与编排，再看运行组装，最后进入所需模块；目录导航见 [源码阅读入口](../../src/README.md)。

| 模块 | 入口 | 职责 |
|---|---|---|
| 统一契约 | [core/contracts.ts](../../src/core/contracts.ts) | KnowledgeInput、Processor、KnowledgeStore、Retriever 及公共输出 |
| 核心 | [core/knowledge.ts](../../src/core/knowledge.ts) | 写入编排、检索及文档操作转发，无配置和外部客户端依赖 |
| 输入整理 | [inputs/prepare.ts](../../src/modules/inputs/prepare.ts) | 统一规范化、空正文拒绝、来源身份准备 |
| 网页输入 | [inputs/url.ts](../../src/modules/inputs/url.ts) | HTTP URL 与 RSS 全文回退共用解析和整理 |
| RSS 正文整理 | [inputs/rss-content.ts](../../src/modules/inputs/rss-content.ts) | 识别摘要与元数据、整理 RSS HTML |
| 默认处理 | [processing/default-processor.ts](../../src/modules/processing/default-processor.ts) | 复用原切片算法、标题上下文、批量向量化与预览 |
| 默认保存 | [storage/knowledge-store.ts](../../src/modules/storage/knowledge-store.ts) | 哈希查重、版本发布、读取、删除及切片版本切换 |
| 默认检索 | [retrieval/search.service.ts](../../src/modules/retrieval/search.service.ts) | 原有混合检索、时间约束、当前版本核对和上下文组装 |
| 运行组装 | [runtime/app.ts](../../src/runtime/app.ts) | 创建具体实例，注入核心、RSS 与维护任务 |

HTTP 使用 KnowledgeApi，RSS 只需要 KnowledgeWriter，MCP 只需要 KnowledgeReader。接口代码不再依赖整套 createServices 返回类型。

## 去重与写入安全

核心的写入方法将统一输入和处理回调交给 Store。Store 直接对正文计算 SHA-256，并在同来源、同文档的锁内判断是否需要调用处理回调。

- 重复正文：跳过切片和 Embedding，仅按现有语义补齐元数据。
- 正文变化或 force：合并历史标题等元数据，再调用 Processor。
- 处理成功：完整写入 ES，等待可见，再通过 PG 事务发布 current 版本。
- 处理或发布失败：保留旧版本，下一次写入清理未发布遗留片段后重试。

save 方法包含保存前的准备，不表示进入该方法就已经执行持久化。昂贵处理仍先于新版本发布，核心没有新增输入整理阶段。

锁继续采用现有进程内实现，不增加多实例写入保证。Store 和 Retriever 是 PG + ES 的配套实现，共享版本状态；替换数据库时可能需要一起替换这两个模块。

## 独立演进

- 新增输入来源：整理正文并构造 KnowledgeInput，调用 ingest；核心不新增来源分支。
- 优化切片：替换 Processor；普通入库与后台升级使用同一个实例。默认处理的 preview 也供重解析 dry-run 使用。
- 调整排序：修改或替换 Retriever，HTTP/MCP 仍传递统一 SearchRequest。
- 升级切片算法：同步定义处理版本及历史数据策略；本次仍使用切片版本 2，没有重建数据。

后台任务位于 `src/runtime/maintenance/`，数据库仓储与共享锁位于 `src/modules/storage/`。backfill、reparse、prune 的 npm 命令不变。回填和历史片段重建属于维护路径，不再次清洗已存储正文；重新抓取网页时仍先走输入整理。

## 错误与验证

AppError 和稳定消息位于 `src/shared/errors.ts`，不依赖 HTTP。`src/interfaces/http/errors.ts` 将错误码映射到 HTTP 状态，并转换 Zod/Multer 等协议错误；现有 REST Result 和 MCP 工具响应保持兼容。

本地测试覆盖无配置目录中的核心导入、输入规范化与身份、处理前去重、处理失败、元数据继承、版本递增、并发删除、升级发布前复核，以及 HTTP/MCP 调用契约。数据库和 ES 生命周期测试使用替身，不等同于真实跨库验证。

Laya 和滑动窗口分段优化留在下一步，尚未增加模型或服务依赖。
