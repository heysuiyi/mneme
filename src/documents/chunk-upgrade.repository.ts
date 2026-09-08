import { postgres } from '../postgres/postgres.service.js';

export interface ChunkUpgradeTask { documentId: string; documentVersion: number; targetChunkingVersion: number; }

export class ChunkUpgradeRepository {
  async enqueue(task: ChunkUpgradeTask): Promise<void> {
    await postgres.query(`INSERT INTO document_chunk_upgrades (document_id, document_version, target_chunking_version)
      VALUES ($1,$2,$3) ON CONFLICT (document_id, document_version, target_chunking_version) DO NOTHING`,
    [task.documentId, task.documentVersion, task.targetChunkingVersion]);
  }
  async claim(): Promise<ChunkUpgradeTask | undefined> {
    const result = await postgres.query<ChunkUpgradeTask>(`WITH candidate AS (
      SELECT document_id, document_version, target_chunking_version FROM document_chunk_upgrades
      WHERE status='pending' ORDER BY updated_at, document_id LIMIT 1 FOR UPDATE SKIP LOCKED
    ) UPDATE document_chunk_upgrades AS task SET status='processing', attempts=attempts+1, updated_at=NOW()
      FROM candidate WHERE task.document_id=candidate.document_id AND task.document_version=candidate.document_version
        AND task.target_chunking_version=candidate.target_chunking_version
      RETURNING task.document_id AS "documentId", task.document_version AS "documentVersion", task.target_chunking_version AS "targetChunkingVersion"`);
    return result.rows[0];
  }
  async finish(task: ChunkUpgradeTask, status: 'completed' | 'failed', error?: string): Promise<void> {
    await postgres.query(`UPDATE document_chunk_upgrades SET status=$4, error_message=$5, updated_at=NOW()
      WHERE document_id=$1 AND document_version=$2 AND target_chunking_version=$3`,
    [task.documentId, task.documentVersion, task.targetChunkingVersion, status, error ?? null]);
  }
  async recover(): Promise<void> {
    await postgres.query(`UPDATE document_chunk_upgrades SET status='pending', error_message=NULL, updated_at=NOW()
      WHERE status='processing' OR (status='failed' AND attempts < 3)`);
  }
}
