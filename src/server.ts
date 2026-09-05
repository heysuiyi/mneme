import { backfillLegacyDocuments } from './documents/backfill.js';
import { config } from './config.js';
import { createServices } from './app.js';
import { RssScheduler } from './rss/rss.scheduler.js';
import { configureLogging, createLogger } from './logging/logger.js';
import { createHttpApp } from './http/app.js';

configureLogging({ level: config.logLevel });
const logger = createLogger('app');
const services = createServices();
const app = createHttpApp(services);

async function main(): Promise<void> {
  logger.info('app.starting');
  await services.elasticsearch.ensureIndex();
  await backfillLegacyDocuments(services.elasticsearch);
  await services.rss.recoverProcessing();
  await new Promise<void>((resolve, reject) => {
    app.listen(config.port, () => { logger.info('app.started', { port: config.port }); resolve(); }).once('error', reject);
  });
  new RssScheduler(services.rss).start();
}
await main();
