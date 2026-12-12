import type { Context, Hono } from 'hono';
import { problem } from '../http/errors.js';
import { buildCatalogue } from '../providers.js';
import { faultsFor } from '../state.js';
import {
  authenticateOperator,
  matchesProviderScope,
  PROVIDER_VARIANTS,
  readPageWindow,
  toResponsePage,
  wrapPayload,
  type ProviderVariant,
} from '../variants.js';
import {
  applyLatency,
  nowSeconds,
  operatorView,
  providerSecret,
  requestId,
  type RouteDeps,
} from './support.js';

const handleCatalogue = async (
  deps: RouteDeps,
  variant: ProviderVariant,
  context: Context,
): Promise<Response> => {
  const view = operatorView(context);
  if (
    authenticateOperator(variant, view, providerSecret(deps, variant), nowSeconds()) === 'denied'
  ) {
    return problem(context, 'operatorUnauthorized');
  }
  if (!matchesProviderScope(variant, { params: context.req.param(), query: view.query })) {
    return problem(context, 'providerMismatch');
  }
  const faults = faultsFor(deps.state, variant.id);
  await applyLatency(variant, faults);
  if (faults.failCatalogue) {
    return problem(context, 'catalogueUnavailable');
  }
  const catalogue = buildCatalogue(variant, deps.config.seed);
  const window = readPageWindow(variant, view.query);
  const games = catalogue.slice(window.offset, window.offset + window.limit);
  const page = toResponsePage(variant, window, catalogue.length);
  return context.json(
    wrapPayload(variant, {
      payload: {
        provider: variant.id,
        currencies: variant.currencies,
        languages: variant.languages,
        total: catalogue.length,
        games,
      },
      secret: providerSecret(deps, variant),
      token: null,
      page,
      requestId: requestId(),
    }),
  );
};

export const registerCatalogueRoutes = (app: Hono, deps: RouteDeps): void => {
  for (const variant of PROVIDER_VARIANTS) {
    app.get(variant.paths.catalogue, (context) => handleCatalogue(deps, variant, context));
  }
};
