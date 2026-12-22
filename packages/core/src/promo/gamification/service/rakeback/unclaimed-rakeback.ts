import type { ExchangeRateReader, Uuid } from '@openora/core/contracts';
import type { RakebackLiability } from '../../contract/index.js';
import { priceRakeback } from './price-rakeback.js';
import { rakebackByCurrency } from './rakeback-by-currency.js';
import type { Db } from './rakeback.types.js';

export async function unclaimedRakeback(
  db: Db,
  rates: ExchangeRateReader,
  referenceCurrency: string,
  userId?: Uuid,
): Promise<RakebackLiability> {
  return priceRakeback(
    db,
    rates,
    referenceCurrency,
    await rakebackByCurrency(db, 'accrued', userId),
  );
}
