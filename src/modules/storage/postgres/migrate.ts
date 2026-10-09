import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Client } from 'pg';
import { config } from '../../../runtime/config.js';
import { postgres, closePostgres } from './postgres.service.js';
import { configureLogging, createLogger } from '../../../runtime/logging/logger.js';

configureLogging({ level: config.logLevel });
const logger = createLogger('postgres.migrate');

const migrationDirectory = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

async function ensureDatabase(): Promise<void> {
  const target = new URL(config.databaseUrl);
  const databaseName = decodeURIComponent(target.pathname.slice(1));
  if (!databaseName || databaseName === 'postgres') return;
  // PostgreSQL identifiers cannot be query parameters; quote the known URL path safely.
  const quotedName = `"${databaseName.replaceAll('"', '""')}"`;
  target.pathname = '/postgres';
  const adminClient = new Client({ connectionString: target.toString() });
  await adminClient.connect();
  try {
    const exists = await adminClient.query('SELECT 1 FROM pg_database WHERE datname = $1', [databaseName]);
    if (!exists.rowCount) {
      await adminClient.query(`CREATE DATABASE ${quotedName}`);
      logger.info('database.created');
    }
  } finally {
    await adminClient.end();
  }
}

async function main(): Promise<void> {
  await ensureDatabase();
  await postgres.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  const files = (await readdir(migrationDirectory)).filter((file) => file.endsWith('.sql')).sort();
  for (const file of files) {
    const applied = await postgres.query('SELECT 1 FROM schema_migrations WHERE name = $1', [file]);
    if (applied.rowCount) continue;
    const sql = await readFile(join(migrationDirectory, file), 'utf8');
    await postgres.query('BEGIN');
    try {
      await postgres.query(sql);
      await postgres.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      await postgres.query('COMMIT');
      logger.info('migration.applied', { migration: file });
    } catch (error) { await postgres.query('ROLLBACK'); throw error; }
  }
}

main().then(closePostgres).catch(async (error) => { logger.error('migration.failed', { error }); await closePostgres(); process.exitCode = 1; });
