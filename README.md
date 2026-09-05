# Mneme

最小 Agent 知识检索闭环：文本、URL、Markdown/TXT → Elasticsearch → 混合检索 → MCP。

## 启动

```powershell
Copy-Item .env.example .env
docker compose -f docker/docker-compose.yml up -d
npm run dev
```

默认使用 DashScope 原生接口：在 `.env` 填入 `DASHSCOPE_API_KEY`。`qwen3.7-text-embedding-flash` 默认是 1024 维，故 `EMBEDDING_DIMENSIONS=1024`；两者必须匹配。若改用 OpenAI-compatible 服务，设置 `EMBEDDING_PROVIDER=openai` 并填入 `EMBEDDING_API_KEY` 和 `EMBEDDING_BASE_URL`。启动 MCP stdio server：

```powershell
npm run mcp
```

## API 示例

```powershell
Invoke-RestMethod http://localhost:3000/ingest/text -Method Post -ContentType 'application/json' -Body '{"title":"LangGraph Notes","content":"...","source":"manual"}'
Invoke-RestMethod http://localhost:3000/search -Method Post -ContentType 'application/json' -Body '{"query":"LangGraph 的状态管理","limit":5}'
```

详见 [V0.1 MVP 架构与契约](./docs/mvp-architecture.md)。
