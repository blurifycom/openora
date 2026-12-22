import type {
  SportsbookPromotionReportInput,
  SportsbookPromotionReportRow,
} from '../../contract/index.js';
import type { BetQueryDeps } from '../bet/bet.types.js';
import { promotionReportOf } from './promotion-report-of.js';

export async function listPromotionReportRows(
  deps: BetQueryDeps,
  range: SportsbookPromotionReportInput,
): Promise<SportsbookPromotionReportRow[]> {
  return promotionReportOf(deps.drizzle.db, range);
}
