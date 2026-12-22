import type { RakebackLiability } from '../../contract/index.js';
import { unclaimedRakeback } from './unclaimed-rakeback.js';
import type { RakebackAdminDeps } from '../shared/deps.js';

export async function readRakebackLiability(deps: RakebackAdminDeps): Promise<RakebackLiability> {
  return unclaimedRakeback(deps.drizzle.db, deps.rates, deps.referenceCurrency);
}
