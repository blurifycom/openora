import { pgEnum, decimal } from 'drizzle-orm/pg-core';
import { GAME_TYPES, WAGER_PRODUCTS } from '@openora/core/contracts';

export const gameTypeEnum = pgEnum('game_type', GAME_TYPES);

export const gameWagerProductEnum = pgEnum('game_wager_product', WAGER_PRODUCTS);

export const rtpColumn = () => decimal({ precision: 19, scale: 18 });
