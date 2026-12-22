import { sql, eq } from 'drizzle-orm';
import { MONEY_PRECISION, MONEY_SCALE } from '@openora/core/contracts';
import { serializeRow } from '@openora/core/server';
import type { AdminGrant, PlayerGrant } from '../../contract/index.js';
import {
  promoGrant,
  promoGrantRound,
  promoOffer,
  promoGrantEntry,
  type PromoGrant,
} from '../../schema/index.js';

const MONEY_FIELDS = [
  'grantedAmount',
  'maxBet',
  'bonusBalance',
  'wageringRequired',
  'wageringProgress',
  'pendingWagered',
  'linkedCash',
  'unlinkedCash',
] as const;

const DATE_FIELDS = ['expiresAt', 'activatedAt', 'closedAt', 'createdAt'] as const;

const SERIALIZE = { dateFields: [...DATE_FIELDS], decimalFields: [...MONEY_FIELDS] };

const GRANT_COLUMNS = {
  id: promoGrant.id,
  offerId: promoGrant.offerId,
  currency: promoGrant.currency,
  source: promoGrant.source,
  sourceRef: promoGrant.sourceRef,
  status: promoGrant.status,
  grantedAmount: promoGrant.grantedAmount,
  bonusBalance: promoGrant.bonusBalance,
  wageringRequired: promoGrant.wageringRequired,
  wageringProgress: promoGrant.wageringProgress,
  pendingWagered: sql<string>`case when ${promoGrant.status} = 'active' then least(
    (
      select coalesce(sum(${promoGrantRound.progressPending}), 0)
      from ${promoGrantRound}
      where ${promoGrantRound.grantId} = ${promoGrant.id}
        and ${promoGrantRound.settledAt} is null
    ),
    greatest(${promoGrant.wageringRequired} - ${promoGrant.wageringProgress}, 0)
  ) else 0 end::numeric(${sql.raw(String(MONEY_PRECISION))}, ${sql.raw(String(MONEY_SCALE))})::text`,
  linkedCash: promoGrant.linkedCash,
  unlinkedCash: promoGrant.unlinkedCash,
  forfeitReason: promoGrant.forfeitReason,
  maxBet: sql<string | null>`${promoGrant.terms} ->> 'maxBet'`,
  playerForfeitable: sql<boolean>`coalesce((${promoGrant.terms}->>'allowPlayerForfeit')::boolean, false)`,
  expiresAt: promoGrant.expiresAt,
  activatedAt: promoGrant.activatedAt,
  closedAt: promoGrant.closedAt,
  createdAt: promoGrant.createdAt,
};

export const COLUMNS = {
  ...GRANT_COLUMNS,
  offerKey: promoOffer.key,
  offerName: promoOffer.name,
};

export const withOffer = eq(promoOffer.id, promoGrant.offerId);

export const ENTRY_COLUMNS = {
  id: promoGrantEntry.id,
  type: promoGrantEntry.type,
  currency: promoGrantEntry.currency,
  bonusAmount: promoGrantEntry.bonusAmount,
  realAmount: promoGrantEntry.realAmount,
  wageringDelta: promoGrantEntry.wageringDelta,
  balanceAfter: promoGrantEntry.balanceAfter,
  createdAt: promoGrantEntry.createdAt,
};

export const ADMIN_COLUMNS = {
  ...COLUMNS,
  userId: promoGrant.userId,
  forfeitNote: promoGrant.forfeitNote,
  forfeitedById: promoGrant.forfeitedBy,
  closedAmount: sql<string | null>`case when ${promoGrant.status} in ('forfeited', 'expired') then (
    select abs(sum(${promoGrantEntry.bonusAmount}))::text
    from ${promoGrantEntry}
    where ${promoGrantEntry.grantId} = ${promoGrant.id}
      and ${promoGrantEntry.type} in ('forfeit', 'expire')
  ) end`,
};

type OfferLabel = { offerKey: string | null; offerName: string | null };

type PlayerGrantRow = {
  [K in Exclude<
    keyof typeof GRANT_COLUMNS,
    'maxBet' | 'playerForfeitable' | 'pendingWagered'
  >]: PromoGrant[K];
} & OfferLabel & { maxBet: string | null; playerForfeitable: boolean; pendingWagered: string };

type AdminGrantRow = PlayerGrantRow & {
  userId: PromoGrant['userId'];
  forfeitNote: PromoGrant['forfeitNote'];
  forfeitedById: PromoGrant['forfeitedBy'];
  forfeitedByName: string | null;
  forfeitedByEmail: string | null;
  closedAmount: string | null;
};

export type UnnamedAdminGrantRow = Omit<AdminGrantRow, 'forfeitedByName' | 'forfeitedByEmail'>;

export function toAdminGrant({
  forfeitedById,
  forfeitedByName,
  forfeitedByEmail,
  ...row
}: AdminGrantRow): AdminGrant {
  return {
    ...serializeRow(row, SERIALIZE),
    forfeitedBy:
      forfeitedById === null
        ? null
        : { id: forfeitedById, name: forfeitedByName, email: forfeitedByEmail },
  };
}

export function toPlayerGrant(row: PlayerGrantRow): PlayerGrant {
  return serializeRow(row, SERIALIZE);
}
