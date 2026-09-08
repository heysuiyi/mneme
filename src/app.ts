import { DashScopeEmbeddingProvider, OpenAICompatibleEmbeddingProvider } from './embedding/embedding.service.js';
import { config } from './config.js';
import { ElasticsearchService } from './elasticsearch/elasticsearch.service.js';
import { IngestService } from './ingest/ingest.service.js';
import { SearchService } from './search/search.service.js';
import { DocumentsService } from './documents/documents.service.js';
import { RssRepository } from './rss/rss.repository.js';
import { RssService } from './rss/rss.service.js';
import { AnalyticsService } from './analytics/analytics.service.js';
import { RssScheduler } from './rss/rss.scheduler.js';
import { SchedulerRepository } from './rss/scheduler.repository.js';
import { SystemService } from './system/system.service.js';
import { DocumentsRepository } from './documents/documents.repository.js';
import { ChunkUpgradeService } from './documents/chunk-upgrade.service.js';

export function createServices() {
  const elasticsearch = new ElasticsearchService();
  const embeddings = config.embeddingProvider === 'dashscope'
    ? new DashScopeEmbeddingProvider()
    : new OpenAICompatibleEmbeddingProvider();
  const documentRepository = new DocumentsRepository();
  const ingest = new IngestService(embeddings, elasticsearch, documentRepository);
  const chunkUpgrades = new ChunkUpgradeService(embeddings, elasticsearch, documentRepository);
  const rss = new RssService(new RssRepository(), ingest);
  const analytics = new AnalyticsService();
  const scheduler = new RssScheduler(rss, analytics, new SchedulerRepository());
  analytics.schedulerStatus = () => scheduler.getStatus();
  return {
    analytics,
    scheduler,
    system: new SystemService(elasticsearch),
    elasticsearch,
    ingest,
    search: new SearchService(embeddings, elasticsearch, documentRepository, chunkUpgrades),
    documents: new DocumentsService(elasticsearch, documentRepository),
    chunkUpgrades,
    rss,
  };
}
