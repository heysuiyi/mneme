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
