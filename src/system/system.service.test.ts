import { describe, expect, it, vi } from 'vitest';
import { SystemService } from './system.service.js';

describe('system stats', () => {
  it('shares a cached sample for concurrent requests', async () => {
    const storageStats = vi.fn().mockResolvedValue({ chunks: 0, primaryStoreBytes: 0, totalStoreBytes: 0 });
    const check = vi.fn().mockResolvedValue(1);
    const service = new SystemService({ storageStats }, check);
    const [a, b] = await Promise.all([service.stats(), service.stats()]);
    expect(a).toEqual(b);
    expect(storageStats).toHaveBeenCalledOnce();
    expect(check).toHaveBeenCalledOnce();
  });
  it('keeps postgres status and null metrics when Elasticsearch fails without leaking errors', async () => {
    const result = await new SystemService({ storageStats: async () => { throw new Error('secret connection string'); } }, async () => 1).stats();
    expect(result.postgres.status).toBe('available');
    expect(result.elasticsearch).toMatchObject({ status: 'unavailable', chunks: null, primaryStoreBytes: null, totalStoreBytes: null });
    expect(JSON.stringify(result)).not.toContain('secret');
  });
  it('retains index metrics when postgres fails', async () => {
    const result = await new SystemService({ storageStats: async () => ({ chunks: 20, primaryStoreBytes: 100, totalStoreBytes: 200 }) }, async () => { throw new Error('db'); }).stats();
    expect(result.postgres.status).toBe('unavailable');
    expect(result.elasticsearch).toMatchObject({ status: 'available', chunks: 20, primaryStoreBytes: 100, totalStoreBytes: 200 });
  });
});
