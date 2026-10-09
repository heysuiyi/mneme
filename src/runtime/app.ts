import { DashScopeEmbeddingProvider, OpenAICompatibleEmbeddingProvider } from '../modules/processing/embedding/embedding.service.js';
import { config } from './config.js';
import { ElasticsearchService } from '../modules/storage/elasticsearch/elasticsearch.service.js';
import { KnowledgeCore } from '../core/knowledge.js';
import { createProcessor } from '../modules/processing/create-processor.js';
import { ChunkUpgradeRepository } from '../modules/storage/chunk-upgrade.repository.js';
import { SearchService } from '../modules/retrieval/search.service.js';
import { PgEsKnowledgeStore } from '../modules/storage/knowledge-store.js';
import { RssRepository } from '../modules/inputs/rss/rss.repository.js';
import { RssService } from '../modules/inputs/rss/rss.service.js';
import { AnalyticsService } from './analytics/analytics.service.js';
import { RssScheduler } from '../modules/inputs/rss/rss.scheduler.js';
import { SchedulerRepository } from '../modules/inputs/rss/scheduler.repository.js';
import { SystemService } from './system/system.service.js';
import { DocumentsRepository } from '../modules/storage/documents.repository.js';
import { ChunkUpgradeService } from './maintenance/chunk-upgrade.service.js';

export function createServices() {
  const elasticsearch = new ElasticsearchService();
  const embeddings = config.embeddingProvider === 'dashscope'
    ? new DashScopeEmbeddingProvider()
    : new OpenAICompatibleEmbeddingProvider();
  const documentRepository = new DocumentsRepository();
  const processor = createProcessor(embeddings, config.chunkingStrategy, config.laya);
  const store = new PgEsKnowledgeStore(elasticsearch, documentRepository);
  const chunkUpgrades = new ChunkUpgradeService(processor, store, new ChunkUpgradeRepository());
  const retriever = new SearchService(embeddings, elasticsearch, documentRepository, chunkUpgrades);
  const knowledge = new KnowledgeCore(processor, store, retriever);
  const rss = new RssService(new RssRepository(), knowledge);
  const analytics = new AnalyticsService();
  const scheduler = new RssScheduler(rss, analytics, new SchedulerRepository());
  analytics.schedulerStatus = () => scheduler.getStatus();
  return {
    analytics,
    scheduler,
    system: new SystemService(elasticsearch),
    elasticsearch,
    documentRepository,
    knowledge,
    chunkUpgrades,
    rss,
  };
}
