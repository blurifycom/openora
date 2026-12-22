import { getUserId } from '@openora/core/server';
import {
  listFavoriteGames,
  listFavoriteGameIds,
  addFavoriteGame,
  removeFavoriteGame,
} from '../service/favorite/add-favorite-game.js';
import { type GamingOs, type GamingRouterDeps } from './shared.js';

export function favoriteRouter(os: GamingOs, { favorites }: GamingRouterDeps) {
  return {
    listFavorites: os.listFavorites.handler(({ context }) =>
      listFavoriteGames(favorites, getUserId(context)),
    ),

    listFavoriteIds: os.listFavoriteIds.handler(({ context }) =>
      listFavoriteGameIds(favorites, getUserId(context)),
    ),

    addFavorite: os.addFavorite.handler(({ input, context }) =>
      addFavoriteGame(favorites, getUserId(context), input.gameId),
    ),

    removeFavorite: os.removeFavorite.handler(({ input, context }) =>
      removeFavoriteGame(favorites, getUserId(context), input.gameId),
    ),
  };
}
