# Retrieval Runtime V2：最小交付计划

状态：**核心实现已完成，评测待补充**。以 [V2 最小架构](../architecture/retrieval-runtime.md) 为准；现行接口以 [api.md](../reference/api.md) 为准。

## 1. 三步交付

| 顺序 | 改动 | 验收 |
|---|---|---|
| 1. 更新闭环 | Document/sourceKey/version/current；RSS URL 与时间贯通；同条目变更重新 pending；同来源去重；新版成功后替换 | 同 sourceKey 的 A→B 可搜索到 B，documentId 不变；失败仍能搜索 A |
| 2. 共用检索 | SearchService 演进为共享 Runtime；time.from/to/preferRecent；mode；depth；三个工具接入 | 默认 balanced、preferRecent=true；时间条件有效；exact 不被语义近似项替代 |
| 3. 回归与说明 | 现有日志补字段、小型质量样例、接口文档、迁移说明 | 报告实际命中、错误样例与耗时；不把单元测试通过等同于质量提高 |

测试伴随每一步，不等第三步才补。第一步完成前不开放尚不能保证语义的时间或版本选项。

## 2. 第一迭代具体工作

- `rss.repository.ts`：保留时间和 URL；变化重排队；处理完成时核对输入快照，避免同步期间的新变更被覆盖。
- `rss.service.ts`：将 sourceKey/canonicalUrl/publishedAt/updatedAt 传入统一 ingest，不再以随机 text 身份摄入 RSS 正文。
- `ingest.service.ts`：同 sourceKey 比 hash；不同来源不因同 hash 丢弃；同文档串行生成版本，新写入完成后才切 current。
- `documents` 表与 ES：只增加必要版本元数据和唯一约束，chunks 带 version；返回前核对 current，避免未完成版本或旧版本混排。
- 恢复路径：新版本失败可重试、旧版保留；进程重启后的遗留 processing 可继续处理。

同 sourceKey、同 hash 的重复输入不新增版本、不重新生成向量。元数据补齐不增加内容版本。本阶段不做历史查询、有效性推理或多 worker 平台。

## 3. 必要功能测试

| 场景 | 预期 |
|---|---|
| RSS 同条目 A→A | documentId/version 不变，不重复 embedding |
| RSS 同条目 A→B | documentId 不变、version 增加，默认只返回 B |
| A→B→A | 第三版仍为新 version |
| 两个来源同正文 | 两份来源均保留，不返回别人的 documentId |
| 新版 embedding 或部分 chunks 写入失败 | 旧 current 保持可检索，未完成新版不返回 |
| 同步发生在处理期间 | 新输入仍待处理，不被旧任务完成状态覆盖 |
| RSS 正文优先路径 | URL、publishedAt 不丢失 |
| publishedAt 缺失 | 无范围可返回；有范围不匹配，不伪造入库日期 |
| 时间边界 | from 包含、to 不包含；反向范围和无时区日期报中文参数错误 |
| preferRecent 省略 / false | 默认开启；关闭后不加时间偏好；均不突破匹配条件 |
| exact 的错误码/版本名 | 不出现仅语义相似的其他标识；Embedding 停机也可查 |
| balanced 普通知识问题 | 不因含有产品名自动变成 exact |
| context 深度 | 同版本相邻片段，受字符预算限制，不改变模式 |
| list_recent | 按 current 文档计数，不让多 chunk 文档占满名额 |
| get_document | 默认 current，可按命中 version 固定读取；不输出向量 |

事务切换和 ES 可见性用临时 PG/ES 集成测试验证；纯 stub 不能证明更新安全。其余规则用单元与 HTTP/MCP 契约测试覆盖。

## 4. 起步评测集

先准备约 15–20 个带预期文档的小样例，包含以下组别，不先建设完整 benchmark 平台：

| 组别 | 示例 | 重点 |
|---|---|---|
| balanced | GPT-6 Astra 有哪些能力 | 普通知识召回，不强制整句精确出现 |
| exact | ECONNRESET、GPT-5.6 Sol、reasoning_effort=max | 精确标识必须满足，不混入近似版本 |
| explore | 比较不同检索策略的适用场景 | 相关来源覆盖与重复片段数量 |
| 更新 | 同一 RSS 条目先旧内容后新内容 | 默认结果为新版 |
| 时间 | 指定日期范围、新旧相关文档、发布时间未知 | 硬边界和默认新鲜度偏好 |

数据与产品名只作为可控样例；真实质量评测需要实际入库文档和人工标注。记录 expected documentId/version，避免“同文档命中了旧版”也算成功。

报告 Hit@5、错误版本命中数、exact 约束违规数、时间越界数和请求耗时；explore 额外人工检查相关来源覆盖。初始门槛是功能样例中旧版/精确约束/时间越界错误为 0，并说明 balanced 相对原 0.4/0.6 基线的变化。小样本成绩不代表生产绝对正确。

不要同时修改融合算法、加入重排模型和修改分词器。保留基线，每次只针对已观察到的失败调整一个因素。若 balanced 用原权重已足够，就先保留。

## 5. 交付状态

已完成：数据模型迁移、文档版本与 current 标记、RSS 更新重处理、三时间字段、默认模式与新鲜度语义、`mode`/`depth`/`time` 参数、HTTP/MCP 共用检索路径、接口文档与自动化测试。

尚待完成：准备 15–20 个带人工标注的质量评测样例，并基于真实语料记录 Hit@5、时间越界与精确匹配违规等结果。现行接口继续以 [api.md](../reference/api.md) 为准。
