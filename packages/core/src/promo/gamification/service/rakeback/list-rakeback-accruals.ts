import { type SQL, eq, and, desc, count } from 'drizzle-orm';
import { pageToOffset } from '@openora/core/server';
import type { ListRakebackAccrualsInput } from '../../contract/index.js';
import { promoRakebackAccrual } from '../../schema/index.js';
import type { RakebackAdminDeps } from './rakeback.types.js';
import { toAccrual } from './rakeback.mappers.js';

export async function listRakebackAccruals(
  deps: RakebackAdminDeps,
  input: ListRakebackAccrualsInput,
) {
  const conditions: SQL[] = [];
  if (input.userId) {
    conditions.push(eq(promoRakebackAccrual.userId, input.userId));
  }
  if (input.status) {
    conditions.push(eq(promoRakebackAccrual.status, input.status));
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;
  const db = deps.drizzle.db;
  const [rows, [total]] = await Promise.all([
    db
      .select()
      .from(promoRakebackAccrual)
      .where(where)
      .orderBy(desc(promoRakebackAccrual.createdAt), desc(promoRakebackAccrual.id))
      .limit(input.limit)
      .offset(pageToOffset(input.page, input.limit)),
    db.select({ n: count() }).from(promoRakebackAccrual).where(where),
  ]);
  return {
    items: rows.map(toAccrual),
    total: Number(total?.n ?? 0),
    page: input.page,
    limit: input.limit,
  };
}
