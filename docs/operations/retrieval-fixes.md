# Retrieval Runtime 修复与部署说明

本轮针对审阅发现的七类问题修复，没有引入 outbox 或复杂历史有效性系统。

## 已修复行为

| 问题 | 当前处理 |
|---|---|
| 升级后旧文档被 current/version 校验全部过滤 | 服务监听前扫描旧 chunks，保留 documentId 与 ES ID、回填 version=1 和目录；识别旧 RSS 来源；跨 ES/PG 中断通过 legacyMigration 标记重试 |
| 同文档并发更新覆盖正文 | 入库按 sourceKey 串行，并与删除共用 documentId 锁；重新读取最新版本后写入，失败重试先清理该未发布版本的遗留 chunks |
| 词法分支提前拒绝导致进程退出 | 两路 Promise 在同一轮绑定错误处理，Embedding 等待期间 ES 错误仍返回到请求异常边界 |
| 删除后同内容无法重新入库 | PG 先将全部版本标记 deleted/current=false，再删除 ES；保留身份与版本序号，重新摄入生成下一版本 |
| get_document/list_recent 返回未发布版本 | 显式检查目录；无 current 返回空，指定 version 也需已发布且未删除；recent 从 PG 当前文档选取；响应不含 vector |
| RSS 元数据变化不更新索引 | 输入指纹包括正文、标题、URL 与时间；Atom published 与 updated 分开取；正文不变时仅同步元数据，不再生成向量 |
| explore/context 参数无实际效果 | explore 增加候选预算并使用 0.2/0.8 权重；context 读取同版本相邻片段并去除重叠，设输出上限 |

balanced 保留 0.4/0.6。exact 不调用 Embedding，词法候选须通过 NFKC、大小写及空白规范化后的连续文本核验。时间范围仍按 publishedAt 左闭右开过滤，日期必须带时区；preferRecent 默认为 true，对所有模式只加最多 0.03 的来源时间分数。

召回最多两轮、每路最多 800 chunks；第二轮复用查询向量。context 最多取命中及前后各一片，单个结果最多 4000 字符，总结果正文最多 24000 字符；裁剪通过 truncated 标记。返回前再次校验 current version。检索结果新增 publishedAt、updatedAt、ingestedAt；前两项未知时为 null。

## 部署步骤

```sh
npm run db:migrate
# 应用停止写入时可先运行，缩短首次启动的回填时间。
npm run documents:backfill
npm run build
npm start
```

先备份现有 PG 与 ES。005 迁移增加 deleted 标记，并把缺少稳定来源键的旧 RSS 条目设为 pending，以恢复被旧全局去重吞掉的来源。

回填也会在每次服务启动、开始监听及启动 RSS scheduler 之前执行；发生错误则启动失败，不通过跳过校验来“恢复”搜索。先写 ES 元数据、确认成功后发布目录记录，重复执行不增加版本。不会把普通的 versioned 未发布孤立数据当作历史文档自动发布；混合冲突需要先修复数据。已有删除标记不会被回填复活。

首次回填时长与历史数据量相关，应在维护窗口先执行独立命令，再做健康检查。该命令只需要现有数据库/ES 配置，不调用 Embedding。005 迁移必须先于新服务执行。

## 运行边界

锁与遗留 processing 恢复按本项目的**单 API 进程**部署实现；同一数据库不能同时运行两个独立写入进程或在服务仍写入时执行回填。多进程写入需要另加跨进程互斥，本轮不宣称已经支持。

删除首先隐藏目录记录，若 ES 物理清理失败，接口会报错，但读取不会再暴露内容；重试 DELETE 可继续清理。记录保留为删除标记以避免旧 ID、旧版本重新暴露。

PG 与 ES 仍不是跨库事务。元数据同步失败会报错并可重试；过渡期间索引过滤可能少召回，但 PG 日期/版本复核阻止不合法候选返回。启动回填期间不提供 HTTP 服务。

## 验证

运行 `npm run build`、`npm test`。新增测试直接调用实际 service/runtime 代码，通过内存存储替身和模拟网络故障覆盖并发、部分写入失败、发布失败、删除、回填重试、RSS Atom 元数据和检索策略。

当前开发环境没有 Docker，未对真实 PostgreSQL/Elasticsearch 执行迁移或故障联调，也没有连接或修改生产数据。部署前仍需在隔离 PG/ES 上核对迁移、索引可见性及备份恢复；单元回归通过不等同于检索质量评测完成。
