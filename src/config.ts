import 'dotenv/config';

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  elasticsearchNode: process.env.ELASTICSEARCH_NODE ?? 'http://localhost:9200',
  index: process.env.ELASTICSEARCH_INDEX ?? 'knowledge_chunks',
  elasticsearchUsername: process.env.ELASTICSEARCH_USERNAME,
  elasticsearchPassword: process.env.ELASTICSEARCH_PASSWORD,
  databaseUrl: process.env.DATABASE_URL ?? 'postgresql://mneme:mneme@localhost:5432/mneme',
  rssSchedulerEnabled: process.env.RSS_SCHEDULER_ENABLED !== 'false',
  rssSyncIntervalMinutes: Number(process.env.RSS_SYNC_INTERVAL_MINUTES ?? 30),
  rssProcessBatchSize: Number(process.env.RSS_PROCESS_BATCH_SIZE ?? 50),
  embeddingProvider: process.env.EMBEDDING_PROVIDER ?? 'openai',
  embeddingBaseUrl: process.env.EMBEDDING_BASE_URL ?? 'https://api.openai.com/v1',
  get embeddingApiKey() { return required('EMBEDDING_API_KEY'); },
  embeddingModel: process.env.EMBEDDING_MODEL ?? 'text-embedding-3-small',
  embeddingDimensions: Number(process.env.EMBEDDING_DIMENSIONS ?? 1536),
  dashscopeEmbeddingUrl: process.env.DASHSCOPE_EMBEDDING_URL ?? 'https://dashscope.aliyuncs.com/api/v1/services/embeddings/text-embedding/text-embedding',
  get dashscopeApiKey() { return required('DASHSCOPE_API_KEY'); },
};
