# Mneme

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

`/health` 是轻量存活/就绪检查端点，应用完成 Elasticsearch index 初始化后返回 `200` 和 `{"ok":true}`。

仓库包含两个工作流：推送 `main` 后，`CI` 先构建并测试；成功后 `Deploy` 会在带有 `self-hosted`、`linux`、`production` 标签的 runner 上部署对应提交。该 runner 应安装 Docker Compose，并且工作目录内须预先保存不受 Git 管理的 `config/.env`。容器内访问依赖服务时，请在该文件中使用 Compose 服务名：

```text
ELASTICSEARCH_NODE=http://elasticsearch:9200
DATABASE_URL=postgresql://mneme:mneme@postgres:5432/mneme
```

部署会等待 PostgreSQL 和 Elasticsearch 就绪、执行可重复的数据库迁移、构建并启动 API，最后以 `curl` 验证 `http://127.0.0.1:3000/health`。Compose 也会把同一端点作为 API 容器的 Docker healthcheck。需要从公网探测时，可在反向代理中将同一路径转发到 API。

## API 示例

```powershell
Invoke-RestMethod http://localhost:3000/ingest/text -Method Post -ContentType 'application/json' -Body '{"title":"LangGraph Notes","content":"...","source":"manual"}'
Invoke-RestMethod http://localhost:3000/search -Method Post -ContentType 'application/json' -Body '{"query":"LangGraph 的状态管理","limit":5}'
```

详见 [V0.1 MVP 架构与契约](./docs/mvp-architecture.md)。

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
