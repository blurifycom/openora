import * as z from 'zod';
import { UuidSchema } from '@openora/core/contracts';
import { oc } from '@orpc/contract';
import { GameSchema } from './catalog.js';

export const GAME_FAVORITE_LIMIT = 200;

export const GameFavoriteInputSchema = z.object({ gameId: UuidSchema });

export type GameFavoriteInput = z.infer<typeof GameFavoriteInputSchema>;

export const GameFavoriteAckSchema = z.object({ success: z.literal(true) });

export const favoriteContract = {
  listFavorites: oc.route({ method: 'GET', path: '/gaming/favorites' }).output(z.array(GameSchema)),

  listFavoriteIds: oc
    .route({ method: 'GET', path: '/gaming/favorites/ids' })
    .output(z.array(UuidSchema)),

  addFavorite: oc
    .route({ method: 'POST', path: '/gaming/favorites' })
    .input(GameFavoriteInputSchema)
    .output(GameFavoriteAckSchema),

  removeFavorite: oc
    .route({ method: 'DELETE', path: '/gaming/favorites/{gameId}' })
    .input(GameFavoriteInputSchema)
    .output(GameFavoriteAckSchema),
};
