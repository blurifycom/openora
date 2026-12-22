import { actorFields, mapErrors, requireAdmin, type AdminGuard } from '@openora/core/server';
import { GameProviderNotFoundError } from '../service/provider/provider.errors.js';
import {
  listActiveGameProviders,
  getActiveGameProviderBySlug,
  listGameProvidersAdmin,
  getGameProvider,
} from '../service/provider/list-active-game-providers.js';
import {
  createGameProvider,
  updateGameProvider,
} from '../service/provider/create-game-provider.js';
import { cachedCatalog, catalogCacheKeys } from '../service/shared/cached-catalog.js';
import { type GamingOs, type GamingRouterDeps } from './shared.js';

export function providerRouter(
  os: GamingOs,
  { providers, cache }: GamingRouterDeps,
  adminGuard: AdminGuard,
) {
  const canView = requireAdmin(adminGuard, 'game-config', 'view');

  return {
    listProviders: os.listProviders.handler(({ input }) =>
      cachedCatalog(cache, catalogCacheKeys.providers(input), () =>
        listActiveGameProviders(providers, input),
      ),
    ),

    getProviderBySlug: os.getProviderBySlug.handler(({ input }) =>
      mapErrors({ NOT_FOUND: GameProviderNotFoundError }, () =>
        cachedCatalog(cache, catalogCacheKeys.provider(input.slug), () =>
          getActiveGameProviderBySlug(providers, input.slug),
        ),
      ),
    ),

    listAdminProviders: os.listAdminProviders
      .use(canView)
      .handler(({ input }) => listGameProvidersAdmin(providers, input)),

    getAdminProvider: os.getAdminProvider
      .use(canView)
      .handler(({ input }) =>
        mapErrors({ NOT_FOUND: GameProviderNotFoundError }, () =>
          getGameProvider(providers, input.id),
        ),
      ),

    createProvider: os.createProvider
      .use(requireAdmin(adminGuard, 'game-config', 'create'))
      .handler(({ input, context }) =>
        createGameProvider(providers, { ...input, ...actorFields(context.admin) }),
      ),

    updateProvider: os.updateProvider
      .use(requireAdmin(adminGuard, 'game-config', 'update'))
      .handler(({ input, context }) =>
        mapErrors({ NOT_FOUND: GameProviderNotFoundError }, () =>
          updateGameProvider(providers, { ...input, ...actorFields(context.admin) }),
        ),
      ),
  };
}
