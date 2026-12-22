import * as z from 'zod';
import { UuidSchema } from '@openora/core/contracts';

export const GAME_FAVORITE_LIMIT = 200;

export const GameFavoriteInputSchema = z.object({ gameId: UuidSchema });

export type GameFavoriteInput = z.infer<typeof GameFavoriteInputSchema>;

export const GameFavoriteAckSchema = z.object({ success: z.literal(true) });
