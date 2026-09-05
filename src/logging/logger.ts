import { AsyncLocalStorage } from 'node:async_hooks';

export const levels = { debug: 10, info: 20, warn: 30, error: 40 } as const;
export type LogLevel = keyof typeof levels;
type Context = { requestId?: string; runId?: string; operationId?: string };
export type LogFields = Record<string, unknown>;
export type LogSink = (line: string) => void;
const context = new AsyncLocalStorage<Context>();
let minimum: LogLevel = 'info';
let sink: LogSink = (line) => { process.stderr.write(line); };

export function parseLogLevel(value: string): LogLevel {
  if (!Object.hasOwn(levels, value)) throw new Error('LOG_LEVEL must be debug, info, warn or error');
  return value as LogLevel;
}

export function configureLogging(options: { level: LogLevel; sink?: LogSink }): void {
  minimum = options.level;
  sink = options.sink ?? ((line) => { process.stderr.write(line); });
}

export function withLogContext<T>(fields: Context, action: () => T): T {
  return context.run({ ...context.getStore(), ...fields }, action);
}

// Keep logging metadata-only. Unknown fields (including payloads and credentials)
// are dropped rather than relying on redaction of arbitrary user text.
const allowedFields = new Set([
  'method', 'route', 'statusCode', 'durationMs', 'tool', 'feedId', 'itemId',
  'documentId', 'outcome', 'feeds', 'claimed', 'indexedRss', 'indexedFulltext',
  'skipped', 'failed', 'intervalMs', 'port', 'migration', 'error', 'errorCode', 'mode', 'depth', 'candidateCount', 'returnedCount',
]);

function safeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { name: 'NonErrorThrown' };
  const details = error as Error & { code?: unknown; status?: unknown };
  return {
    name: /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name) ? error.name : 'Error',
    ...(typeof details.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(details.code) ? { code: details.code } : {}),
    ...(typeof details.status === 'number' && Number.isFinite(details.status) ? { status: details.status } : {}),
  };
}

function metadata(fields: LogFields): LogFields {
  const result: LogFields = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!allowedFields.has(key)) continue;
    if (key === 'error') { result.error = safeError(value); continue; }
    if (typeof value === 'string') result[key] = value.slice(0, 256);
    else if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) result[key] = value;
  }
  return result;
}

export function createLogger(module: string) {
  const write = (level: LogLevel, event: string, fields: LogFields = {}) => {
    if (levels[level] < levels[minimum]) return;
    try {
      sink(JSON.stringify({
        timestamp: new Date().toISOString(), level, service: 'mneme', module,
        event, ...context.getStore(), ...metadata(fields),
      }) + '\n');
    } catch { /* A broken exporter must not change a business operation's result. */ }
  };
  return {
    debug: (event: string, fields?: LogFields) => write('debug', event, fields),
    info: (event: string, fields?: LogFields) => write('info', event, fields),
    warn: (event: string, fields?: LogFields) => write('warn', event, fields),
    error: (event: string, fields?: LogFields) => write('error', event, fields),
  };
}
