import { serve } from '@hono/node-server';
import { createMockProvidersApp } from './app.js';
import { loadConfig } from './config.js';
import { stdoutLogger } from './logger.js';

const config = loadConfig(process.env);
const application = createMockProvidersApp(config);

const server = serve(
  {
    fetch: application.app.fetch,
    hostname: config.host,
    port: config.port,
  },
  (info) => {
    stdoutLogger.info('listening', {
      host: config.host,
      port: config.port,
      address: info.address,
      autoplay: config.autoplay,
    });
  },
);

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    stdoutLogger.error('port_in_use', { host: config.host, port: config.port });
    process.exit(1);
  }
  stdoutLogger.error('server_error', { code: error.code ?? 'unknown' });
  process.exit(1);
});

let closing = false;

const shutdown = (signal: string): void => {
  if (closing) {
    return;
  }
  closing = true;
  stdoutLogger.info('shutdown', { signal });
  void application.flush().then(() => {
    server.close(() => {
      process.exit(0);
    });
  });
};

process.on('SIGINT', () => {
  shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  shutdown('SIGTERM');
});
