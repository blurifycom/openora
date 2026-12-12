import type { Context, Hono } from 'hono';
import { buildOpenApiDocument, MOCK_VERSION } from '../openapi.js';
import { faultsFor } from '../state.js';
import { FAULT_FLAG_NAMES, PROVIDER_VARIANTS, rtpOf } from '../variants.js';
import { type RouteDeps } from './support.js';

const healthResponse = (deps: RouteDeps, context: Context): Response =>
  context.json({
    status: 'ok',
    version: MOCK_VERSION,
    providers: PROVIDER_VARIANTS.length,
    sessions: deps.state.sessions.size,
    rounds: deps.state.rounds.size,
    pendingDeliveries: deps.dispatcher.pending(),
    uptimeMs: Date.now() - Date.parse(deps.state.startedAt),
  });

const protocolResponse = (deps: RouteDeps, context: Context): Response =>
  context.json({
    version: MOCK_VERSION,
    faults: FAULT_FLAG_NAMES,
    providers: PROVIDER_VARIANTS.map((variant) => ({
      id: variant.id,
      ledgerProviderName: variant.ledgerProviderName,
      authScheme: variant.authScheme,
      signatureScheme: variant.signatureScheme,
      envelope: variant.envelope,
      pagination: variant.pagination,
      reportFormat: variant.reportFormat,
      roundIdSource: variant.roundIdSource,
      currencies: variant.currencies,
      languages: variant.languages,
      rtp: rtpOf(variant),
      gameCount: variant.gameCount,
      baseLatencyMs: variant.baseLatencyMs,
      secretEnvVar: variant.secretEnvVar,
      paths: variant.paths,
      faults: faultsFor(deps.state, variant.id),
    })),
  });

export const registerDiscoveryRoutes = (app: Hono, deps: RouteDeps): void => {
  app.get('/health', (context) => healthResponse(deps, context));
  app.get('/protocol', (context) => protocolResponse(deps, context));
  app.get('/openapi.json', (context) => context.json(buildOpenApiDocument(deps.config)));
};
