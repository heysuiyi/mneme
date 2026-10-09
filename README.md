# Mneme

核心流程为“统一输入 → 处理 → 保存”和“检索已保存的数据”。正文整理属于输入阶段。第一次看代码从 [源码阅读入口](./src/README.md) 开始；模块边界见 [核心模块架构](./docs/architecture/core-modules.md)。

检索运行时的设计、已交付范围与剩余评测工作见 [Retrieval Runtime 架构](./docs/architecture/retrieval-runtime.md) 和 [交付计划、评测门槛](./docs/plans/retrieval-runtime-plan.md)。当前 HTTP 与 MCP 契约见 [接口文档](./docs/reference/api.md)。

最小 Agent 知识检索闭环：文本、URL、Markdown/TXT → Elasticsearch → 混合检索 → MCP。

## 启动

```powershell
Copy-Item config/.env.example config/.env
docker compose -f docker/docker-compose.yml up -d
npm run db:migrate
npm run dev
```

默认使用 DashScope 原生接口：在 `config/.env` 填入 `DASHSCOPE_API_KEY`。`qwen3.7-text-embedding-flash` 默认是 1024 维，故 `EMBEDDING_DIMENSIONS=1024`；两者必须匹配。若改用 OpenAI-compatible 服务，设置 `EMBEDDING_PROVIDER=openai` 并填入 `EMBEDDING_API_KEY` 和 `EMBEDDING_BASE_URL`。

服务仅从 `config/.env` 加载配置，不读取或覆盖系统环境变量。部署时将宿主机的配置目录挂载到应用的 `config/` 即可。

`npm run db:migrate` 可重复执行：目标数据库不存在时，会先连接 PostgreSQL 默认的 `postgres` 库并创建它，再创建 RSS feed/条目原始数据表；它不会写入 Elasticsearch。该账户需要拥有 `CREATEDB` 权限。生产环境若不授予该权限，请由 DBA 预先创建目标数据库。

MCP 随 HTTP 服务一起提供，端点为 `https://<你的域名>/mcp`。部署到公网前，必须在反向代理或 API gateway 层为该端点配置认证与 HTTPS。

## GitHub Actions 部署

`/health` 是轻量存活/就绪检查端点，应用完成 Elasticsearch index 初始化后返回 `200` ，Result 的 `data` 为 `{"ok":true}`。

仓库包含两个工作流：推送 `master` 后，`CI` 先构建并测试；成功后 `Deploy` 会在带有 `self-hosted`、`linux`、`production` 标签的 runner 上部署对应提交。该 runner 应安装 Docker Compose。部署只启动 Mneme API，不会创建 Elasticsearch 或 PostgreSQL 容器；其配置从服务器上不受 Git 管理的 `/opt/apps/mneme/config/.env` 以只读方式挂载。请为共享服务填写服务器网络可达的 DNS 名称或内网 IP，而不是 Compose 服务名：

```text
ELASTICSEARCH_NODE=http://<shared-elasticsearch-host>:9200
DATABASE_URL=postgresql://<user>:<password>@<shared-postgres-host>:5432/mneme
```

部署会先连向共享 PostgreSQL 执行可重复的数据库迁移，再构建并启动 API，最后以 `curl` 验证 `http://127.0.0.1:3010/health`。Compose 也会把同一端点作为 API 容器的 Docker healthcheck。需要从公网探测时，可在反向代理中将同一路径转发到 API。

## API 示例

```powershell
Invoke-RestMethod http://localhost:3000/ingest/text -Method Post -ContentType 'application/json' -Body '{"title":"LangGraph Notes","content":"...","source":"manual"}'
Invoke-RestMethod http://localhost:3000/search -Method Post -ContentType 'application/json' -Body '{"query":"LangGraph 的状态管理","limit":5}'
```

详见 [V0.1 MVP 架构与契约](./docs/architecture/mvp-architecture.md)。

## 日志管理

服务输出 JSON 结构化日志，使用 `config/.env` 的 `LOG_LEVEL` 控制级别（默认 `info`）。HTTP 响应头 `X-Request-Id` 可关联请求与 MCP 工具事件；RSS 每轮使用独立 `runId`。Docker 已配置每文件 10 MB、最多 5 个文件的日志轮转。

查看日志：`docker compose -f docker/docker-compose.yml logs -f --tail 100 api`。设计、字段、安全边界、查询与后续集中采集方案见 [日志管理](./docs/operations/logging.md)。

## RSS 验证流程

```powershell
# 1. 新增一个 RSS 或 Atom feed，记录返回的 id。
Invoke-RestMethod http://localhost:3000/rss/feeds -Method Post -ContentType 'application/json' -Body '{"url":"https://example.com/feed.xml"}'
# 2. 拉取条目到 PostgreSQL（不写入 ES）。
Invoke-RestMethod http://localhost:3000/rss/feeds/<id>/sync -Method Post
# 3. 消费 pending 条目，正文解析、向量化并写入 ES。
Invoke-RestMethod http://localhost:3000/rss/process -Method Post -ContentType 'application/json' -Body '{"limit":10}'
```

默认情况下，API 服务启动后会立即同步所有启用的 feed，并按 `RSS_SYNC_INTERVAL_MINUTES` 周期性继续同步和处理。使用 `PATCH /rss/feeds/:id`、请求体 `{"enabled":false}` 可暂停某个 feed。

REST 接口统一返回 `{ code, message, data, requestId }`；成功码为 `SUCCESS`，失败使用中文提示与稳定错误码。原业务字段已移至 `data` 下，详见 [接口文档](./docs/reference/api.md) 与 [Result 与异常管理](./docs/reference/result.md)。

升级检索版本前先执行 `npm run db:migrate`；旧数据可在停止写入时运行 `npm run documents:backfill` 预先回填。详情见 [检索修复与部署说明](./docs/operations/retrieval-fixes.md)。
