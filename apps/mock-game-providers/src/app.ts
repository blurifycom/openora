import { Hono } from 'hono';
import { createCallbackDispatcher } from './callbacks.js';
import type { MockProvidersConfig } from './config.js';
import { problem } from './http/errors.js';
import { stdoutLogger, type Logger } from './logger.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerCatalogueRoutes } from './routes/catalogue.js';
import { registerDiscoveryRoutes } from './routes/discovery.js';
import { registerEndRoutes } from './routes/end.js';
import { registerLaunchRoutes } from './routes/launch.js';
import { registerPlayRoutes } from './routes/play.js';
import { registerReportRoutes } from './routes/report.js';
import { type RouteDeps } from './routes/support.js';
import { createMockState, type MockState } from './state.js';

export type MockProvidersApplication = {
  readonly app: Hono;
  readonly config: MockProvidersConfig;
  readonly state: MockState;
  readonly flush: () => Promise<void>;
  readonly pending: () => number;
};

export type MockProvidersOptions = {
  readonly logger?: Logger;
};

export const createMockProvidersApp = (
  config: MockProvidersConfig,
  options?: MockProvidersOptions,
): MockProvidersApplication => {
  const logger = options?.logger ?? stdoutLogger;
  const state = createMockState({ maxRounds: config.maxRounds });
  const dispatcher = createCallbackDispatcher({ config, state, logger });
  const deps: RouteDeps = { config, state, dispatcher, logger };
  const app = new Hono();

  registerDiscoveryRoutes(app, deps);
  registerCatalogueRoutes(app, deps);
  registerLaunchRoutes(app, deps);
  registerPlayRoutes(app, deps);
  registerEndRoutes(app, deps);
  registerReportRoutes(app, deps);
  registerAdminRoutes(app, deps);

  app.notFound((context) => problem(context, 'unknownRoute'));
  app.onError((error, context) => {
    logger.error('request_failed', { cause: error.name });
    return problem(context, 'internalError');
  });

  return {
    app,
    config,
    state,
    flush: dispatcher.flush,
    pending: dispatcher.pending,
  };
};
