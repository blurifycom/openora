import { and, eq } from 'drizzle-orm';
import type { RakebackAccrual } from '../../contract/index.js';
import { promoRakebackAccrual } from '../../schema/index.js';
import type { RakebackAdminDeps } from '../shared/deps.js';
import {
  RakebackAccrualNotVoidableError,
  RakebackAccrualNotFoundError,
} from './rakeback.errors.js';
import { toAccrual } from './rakeback.mappers.js';
import type { VoidRakebackArgs } from './rakeback.types.js';

export async function voidRakebackAccrual(
  deps: RakebackAdminDeps,
  { adminId, accrualId, reason, meta = {} }: VoidRakebackArgs,
): Promise<RakebackAccrual> {
  return deps.drizzle.db.transaction(async (tx) => {
    const [voided] = await tx
      .update(promoRakebackAccrual)
      .set({ status: 'voided', voidedBy: adminId, voidReason: reason, settledAt: new Date() })
      .where(
        and(eq(promoRakebackAccrual.id, accrualId), eq(promoRakebackAccrual.status, 'accrued')),
      )
      .returning();
    if (!voided) {
      const [existing] = await tx
        .select({ id: promoRakebackAccrual.id })
        .from(promoRakebackAccrual)
        .where(eq(promoRakebackAccrual.id, accrualId));
      throw existing
        ? new RakebackAccrualNotVoidableError()
        : new RakebackAccrualNotFoundError(accrualId);
    }
    await deps.audit.recordInTransaction(tx, {
      actorId: adminId,
      actorType: 'admin',
      action: 'promo.rakeback.voided',
      resourceType: 'promo_rakeback_accrual',
      resourceId: accrualId,
      before: { status: 'accrued' },
      after: {
        status: 'voided',
        userId: voided.userId,
        currency: voided.currency,
        amount: voided.amount,
        reason,
      },
      ...meta,
    });
    return toAccrual(voided);
  });
}
