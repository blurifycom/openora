import type { Uuid } from '@openora/core/contracts';
import type { RakebackPlayerSummary } from '../../contract/index.js';
import { unclaimedRakeback } from './unclaimed-rakeback.js';
import { claimedByCurrency } from './claimed-by-currency.js';
import type { RakebackAdminDeps } from './rakeback.types.js';

export async function getPlayerRakebackSummary(
  deps: RakebackAdminDeps,
  userId: Uuid,
): Promise<RakebackPlayerSummary> {
  const db = deps.drizzle.db;
  return {
    userId,
    ...(await unclaimedRakeback(db, deps.rates, deps.referenceCurrency, userId)),
    lifetimeClaimed: await claimedByCurrency(db, userId),
  };
}
