import { eq, and, desc, count } from 'drizzle-orm';
import { pageToOffset } from '@openora/core/server';
import type { ListRakebackAccrualsInput } from '../../contract/index.js';
import { promoRakebackAccrual } from '../../schema/index.js';
import type { RakebackAdminDeps } from './rakeback.types.js';
import { toAccrual } from './rakeback.mappers.js';

export async function listRakebackAccruals(
  deps: RakebackAdminDeps,
  input: ListRakebackAccrualsInput,
) {
  const where = and(
    input.userId ? eq(promoRakebackAccrual.userId, input.userId) : undefined,
    input.status ? eq(promoRakebackAccrual.status, input.status) : undefined,
  );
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
