import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { parseLogLevel } from './logging/logger.js';

const configPath = path.resolve('config/.env');
const values = dotenv.parse(fs.readFileSync(configPath));

function required(name: string): string {
  const value = values[name];
  if (!value) throw new Error(`Missing required configuration value: ${name}`);
  return value;
}

function value(name: string, fallback: string): string {
  return values[name] ?? fallback;
}

export const config = {
  chunkingStrategy: value('CHUNKING_STRATEGY', 'legacy'),
  laya: {
    baseUrl: value('LAYA_BASE_URL', ''),
    model: value('LAYA_MODEL', 'multilingual'),
    apiKey: values.LAYA_API_KEY,
    timeoutMs: Number(value('LAYA_TIMEOUT_MS', '60000')),
    batchSize: Number(value('LAYA_BATCH_SIZE', '4')),
    maxLen: Number(value('LAYA_MAX_LEN', '4096')),
  },
  logLevel: parseLogLevel(value('LOG_LEVEL', 'info')),
  port: Number(value('PORT', '3000')),
  elasticsearchNode: value('ELASTICSEARCH_NODE', 'http://localhost:9200'),
  index: value('ELASTICSEARCH_INDEX', 'knowledge_chunks'),
  elasticsearchUsername: values.ELASTICSEARCH_USERNAME,
  elasticsearchPassword: values.ELASTICSEARCH_PASSWORD,
  databaseUrl: value('DATABASE_URL', 'postgresql://mneme:mneme@localhost:5432/mneme'),
  rssSchedulerEnabled: value('RSS_SCHEDULER_ENABLED', 'true') !== 'false',
  rssSyncIntervalMinutes: Number(value('RSS_SYNC_INTERVAL_MINUTES', '30')),
  rssProcessBatchSize: Number(value('RSS_PROCESS_BATCH_SIZE', '50')),
  embeddingProvider: value('EMBEDDING_PROVIDER', 'openai'),
  embeddingBaseUrl: value('EMBEDDING_BASE_URL', 'https://api.openai.com/v1'),
  get embeddingApiKey() { return required('EMBEDDING_API_KEY'); },
  embeddingModel: value('EMBEDDING_MODEL', 'text-embedding-3-small'),
  embeddingDimensions: Number(value('EMBEDDING_DIMENSIONS', '1536')),
  dashscopeEmbeddingUrl: value('DASHSCOPE_EMBEDDING_URL', 'https://dashscope.aliyuncs.com/api/v1/services/embeddings/text-embedding/text-embedding'),
  get dashscopeApiKey() { return required('DASHSCOPE_API_KEY'); },
};
