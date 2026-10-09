import { createLogger } from './runtime/logging/logger.js';

// Include configuration/service initialization failures in startup logging.
import('./runtime/server.js').catch((error: unknown) => {
  createLogger('app').error('app.startup.failed', { error });
  process.exitCode = 1;
  // Service clients may already have opened sockets; flush stderr before exiting.
  process.stderr.write('', () => process.exit(1));
});
