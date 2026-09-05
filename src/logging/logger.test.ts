import { afterEach, describe, expect, it } from 'vitest';
import { configureLogging, createLogger, parseLogLevel, withLogContext } from './logger.js';
import { observeMcpTool } from './operation.js';

afterEach(() => configureLogging({ level: 'info' }));

describe('structured logging', () => {
  it('filters severity, protects reserved fields and drops sensitive payloads', () => {
    const lines: string[] = [];
    configureLogging({ level: 'warn', sink: (line) => { lines.push(line); } });
    const logger = createLogger('test');
    logger.info('hidden');
    logger.error('test.failed', {
      level: 'info', requestId: 'forged', password: 'secret', query: 'private text',
      body: { nested: 'secret' }, error: Object.assign(new Error('Bearer secret'), { code: 'ECONNREFUSED', status: 503 }),
    });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ level: 'error', module: 'test', error: { name: 'Error', code: 'ECONNREFUSED', status: 503 } });
    expect(lines[0]).not.toMatch(/secret|private|forged/);
    expect(lines[0].split('\n')).toHaveLength(2);
    expect(() => parseLogLevel('invalid')).toThrow('LOG_LEVEL');
  });

  it('isolates concurrent request contexts and propagates nested MCP operations', async () => {
    const records: Record<string, unknown>[] = [];
    configureLogging({ level: 'info', sink: (line) => { records.push(JSON.parse(line)); } });
    await Promise.all(['a', 'b'].map((requestId) => withLogContext({ requestId }, () =>
      observeMcpTool(requestId, async () => {
        await new Promise((resolve) => setTimeout(resolve, requestId === 'a' ? 10 : 1));
        createLogger('service').info('inside', { tool: requestId });
      }),
    )));
    for (const id of ['a', 'b']) {
      const matching = records.filter((record) => record.tool === id);
      expect(matching).toHaveLength(3);
      expect(matching.every((record) => record.requestId === id)).toBe(true);
      expect(new Set(matching.map((record) => record.operationId)).size).toBe(1);
    }
    createLogger('test').info('outside');
    expect(records.at(-1)).not.toHaveProperty('requestId');
  });

  it('records MCP failures without changing the thrown error and tolerates exporter failure', async () => {
    const records: Record<string, unknown>[] = [];
    configureLogging({ level: 'info', sink: (line) => { records.push(JSON.parse(line)); } });
    const error = new Error('private data');
    await expect(observeMcpTool('search_knowledge', async () => { throw error; })).rejects.toBe(error);
    expect(records.at(-1)).toMatchObject({ event: 'mcp.tool.failed', level: 'error' });
    configureLogging({ level: 'info', sink: () => { throw new Error('disk full'); } });
    await expect(observeMcpTool('list_recent', async () => 42)).resolves.toBe(42);
  });
});
