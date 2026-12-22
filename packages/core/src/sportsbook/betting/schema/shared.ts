import { decimal } from 'drizzle-orm/pg-core';
import { MONEY_PRECISION, MONEY_SCALE } from '@openora/core/contracts';

export const moneyAmount = () => decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE });
