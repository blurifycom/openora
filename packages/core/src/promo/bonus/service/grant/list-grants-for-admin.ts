import { eq, desc } from 'drizzle-orm';
import { userContactsOf, type Uuid, type PageQuery } from '@openora/core/contracts';
import { pageToOffset } from '@openora/core/server';
import type { AdminGrant } from '../../contract/index.js';
import { promoGrant, promoOffer, type PromoGrant } from '../../schema/index.js';
import type { GrantReaderDeps } from '../shared/deps.js';
import { GrantNotFoundError } from './grant.errors.js';
import {
  type UnnamedAdminGrantRow,
  toAdminGrant,
  ADMIN_COLUMNS,
  withOffer,
} from './grant.mappers.js';

async function attachForfeitActors(
  deps: GrantReaderDeps,
  rows: readonly UnnamedAdminGrantRow[],
): Promise<AdminGrant[]> {
  const contacts = await userContactsOf(
    deps.identity,
    rows.flatMap((row) => (row.forfeitedById === null ? [] : [row.forfeitedById])),
  );
  return rows.map((row) => {
    const contact = row.forfeitedById === null ? undefined : contacts.get(row.forfeitedById);
    return toAdminGrant({
      ...row,
      forfeitedByName: contact?.name ?? null,
      forfeitedByEmail: contact?.email ?? null,
    });
  });
}

export async function listGrantsForAdmin(
  deps: GrantReaderDeps,
  userId: Uuid,
  query: PageQuery,
): Promise<AdminGrant[]> {
  const rows = await deps.drizzle.db
    .select(ADMIN_COLUMNS)
    .from(promoGrant)
    .leftJoin(promoOffer, withOffer)
    .where(eq(promoGrant.userId, userId))
    .orderBy(desc(promoGrant.createdAt), desc(promoGrant.id))
    .limit(query.limit)
    .offset(pageToOffset(query.page, query.limit));
  return attachForfeitActors(deps, rows);
}

export async function getGrantForAdmin(
  deps: GrantReaderDeps,
  id: PromoGrant['id'],
): Promise<AdminGrant> {
  const [row] = await deps.drizzle.db
    .select(ADMIN_COLUMNS)
    .from(promoGrant)
    .leftJoin(promoOffer, withOffer)
    .where(eq(promoGrant.id, id));
  if (!row) {
    throw new GrantNotFoundError(id);
  }
  const [grant] = await attachForfeitActors(deps, [row]);
  return grant;
}
