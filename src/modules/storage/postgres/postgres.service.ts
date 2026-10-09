import { Pool } from 'pg';
import { config } from '../../../runtime/config.js';

export const postgres = new Pool({ connectionString: config.databaseUrl });

export async function closePostgres(): Promise<void> {
  await postgres.end();
}
