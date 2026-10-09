import { backfillLegacyDocuments } from './maintenance/backfill.js';
import { config } from './config.js';
import { createServices } from './app.js';
import { configureLogging, createLogger } from './logging/logger.js';
import { createHttpApp } from '../interfaces/http/app.js';

configureLogging({ level: config.logLevel });
const logger = createLogger('app');
const services = createServices();
const app = createHttpApp(services);

async function main(): Promise<void> {
  logger.info('app.starting');
  await services.elasticsearch.ensureIndex();
  await backfillLegacyDocuments(services.elasticsearch, services.documentRepository);
  await services.rss.recoverProcessing();
  await services.analytics.recoverRuns();
  await services.scheduler.initialize();
  await services.chunkUpgrades.start();
  await new Promise<void>((resolve, reject) => {
    app.listen(config.port, () => { logger.info('app.started', { port: config.port }); resolve(); }).once('error', reject);
  });
  services.scheduler.start();
}
await main();
