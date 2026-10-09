import { describe, expect, it } from 'vitest';
import { RssService } from './rss.service.js';
import type { RssRepository } from './rss.repository.js';
import type { KnowledgeWriter } from '../../../core/contracts.js';

describe('RSS item presentation', () => {
  it('exposes known failures and hides arbitrary stored exceptions and stale errors', async () => {
    const repository = { listItems: async () => ({ total: 4, items: [
      { id: '1', status: 'failed', storedError: 'secret SQL credentials' },
      { id: '2', status: 'failed', storedError: 'RSS item has no usable content or article URL' },
      { id: '3', status: 'failed', storedError: '网页中未找到可读取的正文' },
      { id: '4', status: 'pending', storedError: 'old error' },
    ] }) };
    const result = await new RssService(repository as unknown as RssRepository, {} as KnowledgeWriter).listItems({ page: 1, limit: 5 });
    expect(result.items.map((item: { errorMessage: string | null }) => item.errorMessage)).toEqual([
      '条目处理失败，请通过条目标识查询服务日志', '条目缺少可用正文和文章地址', '网页中未找到可读取的正文', null,
    ]);
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(JSON.stringify(result)).not.toContain('storedError');
  });
});
