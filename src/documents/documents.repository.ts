import { postgres } from '../postgres/postgres.service.js';
import type { SourceType } from '../types.js';

export interface DocumentVersion {
  documentId: string; version: number; sourceType: SourceType; sourceKey: string; canonicalUrl?: string;
  title?: string; publishedAt?: string; updatedAt?: string; ingestedAt: string; contentHash: string; current: boolean; deleted?: boolean;
  activeChunkingVersion?: number;
}
const columns = `document_id AS "documentId", version, source_type AS "sourceType", source_key AS "sourceKey", canonical_url AS "canonicalUrl", title, published_at AS "publishedAt", source_updated_at AS "updatedAt", ingested_at AS "ingestedAt", content_hash AS "contentHash", current, deleted, active_chunking_version AS "activeChunkingVersion"`;
function dates(row: DocumentVersion): DocumentVersion {
  const iso = (value: unknown) => value instanceof Date ? value.toISOString() : typeof value === 'string' ? value : undefined;
  return { ...row, publishedAt: iso(row.publishedAt), updatedAt: iso(row.updatedAt), ingestedAt: iso(row.ingestedAt)! };
}
export class DocumentsRepository {
  private async rows(where: string, values: unknown[]): Promise<DocumentVersion[]> {
    return (await postgres.query<DocumentVersion>(`SELECT ${columns} FROM documents ${where}`, values)).rows.map(dates);
  }
  async latestBySourceKey(key: string) { return (await this.rows('WHERE source_key=$1 ORDER BY version DESC LIMIT 1', [key]))[0]; }
  async latest(id: string) { return (await this.rows('WHERE document_id=$1 ORDER BY version DESC LIMIT 1', [id]))[0]; }
  async currentBySourceKey(key: string) { return (await this.rows('WHERE source_key=$1 AND current AND NOT deleted', [key]))[0]; }
  async current(id: string) { return (await this.rows('WHERE document_id=$1 AND current AND NOT deleted', [id]))[0]; }
  async published(id: string, version: number) { return (await this.rows('WHERE document_id=$1 AND version=$2 AND NOT deleted', [id, version]))[0]; }
  async currents(ids: string[]) { return this.rows('WHERE document_id=ANY($1::text[]) AND current AND NOT deleted', [ids]); }
  async recent(limit: number) { return this.rows('WHERE current AND NOT deleted ORDER BY ingested_at DESC, document_id DESC LIMIT $1', [limit]); }
  async recentPage(offset: number, limit: number) {
    return this.rows('WHERE current AND NOT deleted ORDER BY ingested_at DESC, document_id DESC OFFSET $1 LIMIT $2', [offset, limit]);
  }
  async countCurrent(): Promise<number> {
    const result = await postgres.query<{ count: string }>('SELECT COUNT(*) AS count FROM documents WHERE current AND NOT deleted');
    return Number(result.rows[0]?.count ?? 0);
  }
  async isCurrent(id: string, version: number) { return (await this.current(id))?.version === version; }
  async remove(id: string): Promise<void> {
    // Keep version numbers and identity, but hide every version before physical deletion.
    await postgres.query('UPDATE documents SET current=false, deleted=true WHERE document_id=$1', [id]);
  }
  async updateMetadata(row: DocumentVersion): Promise<void> {
    await postgres.query(`UPDATE documents SET title=$3, canonical_url=$4, published_at=$5, source_updated_at=$6 WHERE document_id=$1 AND version=$2 AND current AND NOT deleted`, [row.documentId, row.version, row.title ?? null, row.canonicalUrl ?? null, row.publishedAt ?? null, row.updatedAt ?? null]);
  }
  async content(id: string, version: number): Promise<string | undefined> {
    return (await postgres.query<{ content: string }>('SELECT normalized_content AS content FROM documents WHERE document_id=$1 AND version=$2', [id, version])).rows[0]?.content ?? undefined;
  }
  async saveContentIfMissing(id: string, version: number, content: string): Promise<void> {
    await postgres.query('UPDATE documents SET normalized_content=COALESCE(normalized_content,$3) WHERE document_id=$1 AND version=$2', [id, version, content]);
  }
  async activateChunkingVersion(id: string, version: number, chunkingVersion: number): Promise<boolean> {
    const result = await postgres.query('UPDATE documents SET active_chunking_version=$3 WHERE document_id=$1 AND version=$2 AND current AND NOT deleted', [id, version, chunkingVersion]);
    return (result.rowCount ?? 0) > 0;
  }
  async legacyRss(itemId: string, documentId: string) {
    const result = await postgres.query<{ sourceKey: string; url?: string; publishedAt?: Date }>(`SELECT source_key AS "sourceKey", url, published_at AS "publishedAt" FROM rss_items WHERE id=$1 AND document_id=$2`, [itemId, documentId]);
    return result.rows[0];
  }
  async publish(next: Omit<DocumentVersion, 'current'> & { normalizedContent?: string }): Promise<void> {
    const client = await postgres.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE documents SET current=false WHERE document_id=$1 AND current', [next.documentId]);
      await client.query(`INSERT INTO documents (document_id, version, source_type, source_key, canonical_url, title, published_at, source_updated_at, ingested_at, content_hash, current, active_chunking_version, normalized_content) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$11,$12)`, [next.documentId, next.version, next.sourceType, next.sourceKey, next.canonicalUrl ?? null, next.title ?? null, next.publishedAt ?? null, next.updatedAt ?? null, next.ingestedAt, next.contentHash, next.activeChunkingVersion ?? 1, next.normalizedContent ?? null]);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }
}
