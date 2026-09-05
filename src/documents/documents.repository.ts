import { postgres } from '../postgres/postgres.service.js';
import type { SourceType } from '../types.js';

export interface DocumentVersion {
  documentId: string; version: number; sourceType: SourceType; sourceKey: string; canonicalUrl?: string;
  title?: string; publishedAt?: string; updatedAt?: string; ingestedAt: string; contentHash: string; current: boolean;
}

export class DocumentsRepository {
  async currentBySourceKey(sourceKey: string): Promise<DocumentVersion | undefined> {
    const result = await postgres.query<DocumentVersion>(`SELECT document_id AS "documentId", version, source_type AS "sourceType", source_key AS "sourceKey", canonical_url AS "canonicalUrl", title, published_at AS "publishedAt", source_updated_at AS "updatedAt", ingested_at AS "ingestedAt", content_hash AS "contentHash", current FROM documents WHERE source_key = $1 AND current`, [sourceKey]);
    return result.rows[0];
  }
  async current(documentId: string): Promise<DocumentVersion | undefined> {
    const result = await postgres.query<DocumentVersion>(`SELECT document_id AS "documentId", version, source_type AS "sourceType", source_key AS "sourceKey", canonical_url AS "canonicalUrl", title, published_at AS "publishedAt", source_updated_at AS "updatedAt", ingested_at AS "ingestedAt", content_hash AS "contentHash", current FROM documents WHERE document_id = $1 AND current`, [documentId]);
    return result.rows[0];
  }
  async isCurrent(documentId: string, version: number): Promise<boolean> {
    const result = await postgres.query('SELECT 1 FROM documents WHERE document_id = $1 AND version = $2 AND current', [documentId, version]);
    return Boolean(result.rowCount);
  }
  async publish(next: Omit<DocumentVersion, 'current'>): Promise<void> {
    const client = await postgres.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE documents SET current = false WHERE document_id = $1 AND current', [next.documentId]);
      await client.query(`INSERT INTO documents (document_id, version, source_type, source_key, canonical_url, title, published_at, source_updated_at, ingested_at, content_hash, current) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true)`, [next.documentId, next.version, next.sourceType, next.sourceKey, next.canonicalUrl ?? null, next.title ?? null, next.publishedAt ?? null, next.updatedAt ?? null, next.ingestedAt, next.contentHash]);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }
}
