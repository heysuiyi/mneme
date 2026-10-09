# 日志管理设计与基础框架

状态：基础框架 **Implemented**，集中采集、检索界面与告警 **Proposed**。

## 1. 目标与参考

让 HTTP、MCP、RSS 后台任务和迁移使用统一日志格式，能够回答：哪个入口失败、何时失败、耗时多少、同一次操作发生了哪些事件。日志输出与业务数据存储解耦，生产容器有明确的磁盘保留上限。

参考本地 `E:/Coding/deepseek-harness` 的 `vendor/cordis/src/logger.ts`（命名 logger、结构化消息、Exporter 接口）和 `vendor/logger-console`（输出端负责格式与过滤）。Mneme 是 Express 单进程服务，因此借鉴职责划分，以 Node 原生 AsyncLocalStorage 和可替换 sink 实现；不引入参考项目的 Cordis 插件运行时。本次没有新增 npm 依赖。

## 2. 架构与文件职责

```text
HTTP requestId ──→ REST / MCP operationId ──→ 业务服务
RSS runId ────────────────────────────────→ RSS 条目处理
启动 / 数据库迁移 ───────────────────────→ 生命周期事件
                         ↓
           命名 Logger → 级别过滤 → 元数据白名单
                         ↓
                  JSON Lines / stderr
                         ↓
             Docker json-file / 大小轮转
                         ↓（后续）
              采集器 → 独立日志存储 → 检索与告警
```

| 文件 | 职责 |
|---|---|
| `src/runtime/logging/logger.ts` | 级别、命名模块、上下文传播、安全字段与输出接口 |
| `src/interfaces/http/request-logging.ts` | 请求关联、完成/中断事件、统一异常响应 |
| `src/runtime/logging/operation.ts` | MCP 工具开始、成功与失败观测 |
| `src/main.ts` / `src/runtime/server.ts` | 启动引导与应用初始化；捕获配置和启动失败 |
| `src/modules/inputs/rss/rss.scheduler.ts` | 每轮任务独立 runId、结果与失败恢复 |
| `docker/docker-compose.yml` | 容器日志轮转策略 |

## 3. 日志契约

一条事件一行合法 JSON，时间统一为 UTC ISO 8601。应用日志全部输出到 stderr，stdout 保持可用于协议或脚本结果。sink 可替换用于测试或未来采集适配；基础框架不承担远程发送队列。

示例（ID 为缩写）：

```json
{"timestamp":"2026-09-05T11:00:00.000Z","level":"info","service":"mneme","module":"mcp","event":"mcp.tool.completed","requestId":"req-...","operationId":"op-...","tool":"search_knowledge","durationMs":82.31}
```

| 字段 | 约定 |
|---|---|
| timestamp / level / service / module / event | 每条事件必有；event 是固定事件名，不拼接用户输入 |
| requestId | 服务端为每次 HTTP 请求生成 UUID，响应头 `X-Request-Id` 返回；不信任传入同名头 |
| operationId | 每次 MCP 工具执行生成 UUID；同一次执行的开始、完成或失败共享该值 |
| runId | 每轮 RSS 调度生成 UUID；通过异步上下文传给条目处理 |
| durationMs | 单调时钟测量的毫秒耗时 |
| method / route / statusCode | HTTP 方法、路由模板、状态码；中断以日志状态 499 表示，并非实际发送 499 |
| tool / feedId / itemId / documentId | 定位操作所需的业务标识 |
| error | 异常类型，以及可用且通过格式校验的 code、数字 status |

级别顺序：debug < info < warn < error。`config/.env` 中 `LOG_LEVEL=info` 为默认值，支持以上四个值，修改后重启。非法值使启动失败。配置仍只读取配置文件，不读取系统环境变量。

info 记录正常业务操作；warn 记录 HTTP 4xx 与条目处理失败结果；error 记录 HTTP 5xx、工具异常、调度异常与迁移失败。成功的 `/health` 完成日志降为 debug，减少探活噪声。MCP GET SSE 的完成耗时表示连接持续时间，工具执行耗时以 `mcp.tool.*` 为准。

## 4. 已接入事件

| 范围 | 事件与含义 |
|---|---|
| 应用 | `app.starting`、`app.started`、`app.startup.failed` |
| HTTP | `http.request.completed`（含 404、中断）、`http.request.failed`（异常原因分类） |
| MCP | `mcp.tool.started`、`mcp.tool.completed`、`mcp.tool.failed`；覆盖三个现有工具 |
| RSS | `rss.scheduler.started`、`rss.run.started/completed/failed`、`rss.feed.sync.failed`、`rss.item.processed/failed` |
| 迁移 | `database.created`、`migration.applied`、`migration.failed` |

一次 HTTP 异常会有一条 failed 诊断事件和一条 completed 访问事件。计算访问量或 HTTP 错误率只使用 completed，避免重复计数。工具异常可能被 MCP SDK 转成 HTTP 200 的 `isError` 结果，MCP 错误率必须使用工具事件；SDK 在回调执行前拒绝的无效参数不属于工具执行事件。

RSS 单个 feed 同步失败后继续其他 feed；整轮异常会记录并释放运行标记，后续定时轮次仍可执行。`rss.run.completed` 表示本轮流程结束，应同时检查条目 failed 计数和该 runId 下的 feed 失败事件。

## 5. 数据边界与错误响应

默认采用元数据白名单，不序列化请求体、响应体、搜索词、文档正文、向量、请求头、MCP session ID、完整 URL、配置对象或数据库连接串。异常的原始 message、stack、cause 也不进入日志，因为依赖可能把正文、认证信息或请求参数放进这些字段；debug 级别同样遵守该规则。

未知字段丢弃，字符串元数据最多 256 字符，复杂对象仅允许专门处理后的 error。调用方必须保证白名单字段确实是相应元数据，不能将正文塞入 documentId 等字段；白名单并非任意文本脱敏器。新增字段需先检查数据来源，再扩展白名单和测试。

HTTP 异常现在由统一异常处理器输出中文 Result（`code/message/data/requestId`），保留 400/404/409/413/415/422/500/502 等状态语义；业务错误码与未知异常屏蔽规则见 [Result 与异常管理](../reference/result.md)。MCP 保留协议结构，工具执行异常也使用安全中文提示。

限制：本阶段对无错误码的通用 Error 只能定位事件和业务 ID，无法从日志重建堆栈或详细异常原因。后续可增加经过审查的稳定业务错误码，不应直接开启全文异常输出。RSS 数据库中原有的错误详情字段保留原有行为，访问控制和保留策略不由这个 logger 管理。

## 6. 部署、保留与查询

Compose 为 API 配置 `json-file`，单文件 `10m`、最多 `5` 个文件，即每容器约 50 MB 的轮转预算（另有元数据与轮转开销）。它是按容量淘汰，不保证保留固定天数。Docker 负责收集与轮转，应用不直接写日志文件，不向知识检索索引写日志。

部署新代码后重建容器使日志驱动配置生效，现有 CI/CD 部署流程可以完成这一步。以下命令供服务器运维使用：

```sh
# 最近 30 分钟日志与实时跟随
docker compose -f docker/docker-compose.yml logs --since 30m --tail 200 api
docker compose -f docker/docker-compose.yml logs -f --tail 100 api

# 安装 jq 的 Linux 主机上，去掉 Compose 前缀后按关联 ID 检索
docker compose -f docker/docker-compose.yml logs --no-color --no-log-prefix --since 1h api 2>&1 \
  | jq -R 'fromjson? | select(.requestId == "替换为响应头中的ID")'

# 检查轮转配置是否生效
docker inspect --format '{{json .HostConfig.LogConfig}}' "$(docker compose -f docker/docker-compose.yml ps -q api)"
```

从 HTTP 响应头获取 requestId，查询相同 ID 的访问和工具事件；后台任务按 runId 追踪，再用 itemId/feedId 定位条目。读取 Docker 日志需要宿主机权限，当前不提供公开日志 API。

本地运行 `npm run dev` 可直接看到 JSON 日志；若使用重定向到文件，需自行轮转，应用不会自动清理该文件。容器被删除或服务器磁盘丢失时，这些本地日志不提供持久归档保证。

## 7. 后续阶段（Proposed）

1. 集中采集：增加 Fluent Bit 或 Vector，解析 Docker 外层封装与应用 JSON；发送到独立日志存储。若复用 Elasticsearch 集群，使用独立日志索引、权限和生命周期，禁止混入 `knowledge_chunks`。具体采集器与容量在部署评估后确定。
2. 保留策略：以 7 天可检索作为初始提案，根据日增量、敏感度与磁盘容量确认生命周期，容器轮转作为本机缓冲。
3. 查询与告警：提供按 module/event/requestId/runId 的查询；对持续 HTTP 5xx、MCP 工具失败率、RSS 连续失败和日志采集中断设置阈值、通知渠道和去重策略。
4. 深入诊断：为 Embedding、ES、PostgreSQL 调用增加稳定错误码和依赖耗时，再评估 OpenTelemetry 链路；同时考虑采样、远程队列背压及优雅退出刷新。

以上均未部署，本次不包含日志 UI、远程采集、告警平台或完整审计系统。当前 stderr 输出依赖 Node/Docker，不能保证进程强制终止、输出管道故障时零丢失；替换 sink 的同步异常不会影响业务结果。

## 8. 验证

`npm run build` 与 `npm test` 覆盖：级别过滤、保留字段防覆盖、敏感数据排除、并发上下文隔离、输出器异常、HTTP 路由模板/请求关联/400/413/500/探活过滤、真实 MCP SDK HTTP 握手和工具失败关联，以及 RSS 失败后下一轮恢复。

测试使用本地临时 HTTP 端口和业务 stub，不连接线上 ES、PostgreSQL 或 Embedding 服务。生产轮转和服务器检索需要部署后按上面的命令验收。
