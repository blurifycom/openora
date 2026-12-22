import { moneyCompare, MONEY_ZERO } from '@openora/core/server';

export const isPositive = (amount: string) => moneyCompare(amount, MONEY_ZERO) > 0;
