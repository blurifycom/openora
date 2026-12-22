import type { DrizzleTx } from '@openora/core/server';
import { announceCashCredits } from './announce-cash-credits.js';
import type { CashCreditAnnouncer, CashCredit } from './shared.types.js';

export const announceCashCredit = (
  tx: DrizzleTx,
  announcer: CashCreditAnnouncer,
  { userId, ...credit }: CashCredit,
): Promise<void> => announceCashCredits(tx, announcer, userId, [credit]);
