import { decimal } from 'drizzle-orm/pg-core';
import {
  MONEY_PRECISION,
  MONEY_SCALE,
  CONTRIBUTION_PERCENT_PRECISION,
  CONTRIBUTION_PERCENT_SCALE,
} from '@openora/core/contracts';

export const moneyColumn = () => decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE });

export const percent = () =>
  decimal({ precision: CONTRIBUTION_PERCENT_PRECISION, scale: CONTRIBUTION_PERCENT_SCALE });
