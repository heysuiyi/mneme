import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createLogger, withLogContext, type LogFields } from './logger.js';

const logger = createLogger('mcp');

/** SDK tool failures can be returned inside HTTP 200; record tool outcome separately. */
export function observeMcpTool<T>(tool: string, action: () => Promise<T>): Promise<T> {
  return withLogContext({ operationId: randomUUID() }, async () => {
    const started = performance.now();
    const fields = (): LogFields => ({ tool, durationMs: Math.round((performance.now() - started) * 100) / 100 });
    logger.info('mcp.tool.started', { tool });
    try {
      const result = await action();
      logger.info('mcp.tool.completed', fields());
      return result;
    } catch (error) {
      logger.error('mcp.tool.failed', { ...fields(), error });
      throw error;
    }
  });
}
