import * as z from 'zod';
import { sql, and, eq } from 'drizzle-orm';
import {
  UuidSchema,
  CurrencyTickerInputSchema,
  MoneyAmountSchema,
  BonusGrantSourceSchema,
  WagerProductSchema,
  TimestampSchema,
  GrantSlotTakenPolicySchema,
  type BonusGrantArgs,
  type BonusGrantOutcome,
  type BonusFundSettings,
} from '@openora/core/contracts';
import { isPositiveMoney, moneyCompare, moneyScaleBy, type DrizzleTx } from '@openora/core/server';
import { BonusFundSettingsSchema } from '../../contract/index.js';
import {
  promoGrant,
  promoGrantEntry,
  type GrantTermsSnapshot,
  promoWeightProfile,
  promoWeight,
} from '../../schema/index.js';
import { DEFAULT_FUND_SETTINGS } from '../shared/fund-bucket.js';
import { withGrantSlotLock, isSlotTaken } from '../shared/bonus-locks.js';
import { maxBetTermsIssues, resolveMaxBet } from '../shared/resolve-max-bet.js';
import type { GrantDeps } from '../shared/deps.js';
import {
  GrantConflictError,
  WagerWeightProfileNotFoundError,
  UnusableWeightProfileError,
} from './grant.errors.js';

const MAX_WAGERING_MULTIPLIER = '1000';

const MAX_EXPIRY_DAYS = 3650;

export const DEFAULT_WEIGHT_PROFILE_NAME = 'default';

const DEFAULT_GRANT_TERMS = { wageringMultiplier: '1', expiryDays: 30 } as const;

const grantArgsSchema = z
  .object({
    userId: UuidSchema,
    currency: CurrencyTickerInputSchema,
    amount: MoneyAmountSchema.refine(isPositiveMoney, 'must be greater than zero'),
    source: BonusGrantSourceSchema,
    sourceRef: z.string().min(1),
    actor: z.union([
      z.object({ type: z.literal('admin'), id: UuidSchema }),
      z.object({ type: z.literal('system') }),
    ]),
    offerId: UuidSchema.optional(),
    terms: z
      .object({
        wageringMultiplier: MoneyAmountSchema.refine(
          isPositiveMoney,
          'must be greater than zero',
        ).refine(
          (v) => moneyCompare(v, MAX_WAGERING_MULTIPLIER) <= 0,
          `must not exceed ${MAX_WAGERING_MULTIPLIER}`,
        ),
        expiryDays: z.number().int().positive().max(MAX_EXPIRY_DAYS),
        weightProfileId: UuidSchema.optional(),
        maxBet: MoneyAmountSchema.refine(isPositiveMoney, 'must be greater than zero')
          .nullable()
          .optional(),
        maxWinMultiplier: MoneyAmountSchema.refine(isPositiveMoney, 'must be greater than zero')
          .nullable()
          .optional(),
        excludedProducts: z.array(WagerProductSchema).optional(),
        maxBetRate: MoneyAmountSchema.refine(isPositiveMoney, 'must be greater than zero')
          .nullable()
          .optional(),
        maxBetFloor: MoneyAmountSchema.refine(isPositiveMoney, 'must be greater than zero')
          .nullable()
          .optional(),
        maxBetCeiling: MoneyAmountSchema.refine(isPositiveMoney, 'must be greater than zero')
          .nullable()
          .optional(),
        maxBetExemptProducts: z.array(WagerProductSchema).optional(),
        funds: BonusFundSettingsSchema.optional(),
        allowPlayerForfeit: z.boolean().optional(),
      })
      .superRefine((terms, ctx) => {
        for (const message of maxBetTermsIssues(terms)) {
          ctx.addIssue({ code: 'custom', message });
        }
      })
      .default(DEFAULT_GRANT_TERMS),
    convertedFrom: z
      .object({
        currency: CurrencyTickerInputSchema,
        rate: MoneyAmountSchema.refine(isPositiveMoney, 'must be greater than zero'),
        asOf: TimestampSchema,
        minDeposit: MoneyAmountSchema,
        maxGrantAmount: MoneyAmountSchema,
      })
      .optional(),
    onSlotTaken: GrantSlotTakenPolicySchema.default('pending'),
    buckets: z.object({ linked: MoneyAmountSchema, unlinked: MoneyAmountSchema }).optional(),
    wageringRequired: MoneyAmountSchema.refine(
      isPositiveMoney,
      'must be greater than zero',
    ).optional(),
  })
  .refine((a) => (a.source === 'manual') === (a.actor.type === 'admin'), {
    message: 'a manual grant must name the admin who issued it, and no other source may name one',
    path: ['actor'],
  })
  .refine((a) => MoneyAmountSchema.safeParse(requirementOf(a)).success, {
    message: 'wagering requirement is too large to store',
    path: ['amount'],
  });

type ParsedGrantArgs = z.infer<typeof grantArgsSchema>;

type OpenedGrant = {
  status: 'pending' | 'active';
  wageringRequired: string;
  terms: GrantTermsSnapshot;
};

function requirementOf(args: {
  amount: string;
  terms: { wageringMultiplier: string };
  wageringRequired?: string;
}): string {
  return args.wageringRequired ?? moneyScaleBy(args.amount, args.terms.wageringMultiplier);
}

export async function grantBonus(
  deps: GrantDeps,
  tx: DrizzleTx,
  rawArgs: BonusGrantArgs,
): Promise<BonusGrantOutcome> {
  const args = grantArgsSchema.parse(rawArgs);
  return withGrantSlotLock(tx, deps.concurrency, args, () => grantUnderSlotLock(deps, tx, args));
}

async function grantUnderSlotLock(
  deps: GrantDeps,
  tx: DrizzleTx,
  args: ParsedGrantArgs,
): Promise<BonusGrantOutcome> {
  const wageringRequired = requirementOf(args);

  const replayed = await findReplayedGrant(tx, args, wageringRequired);
  if (replayed) {
    return replayed;
  }
  const slotTaken = await isSlotTaken(tx, deps.concurrency, args);
  if (slotTaken && args.onSlotTaken === 'refuse') {
    return { ok: false, reason: 'slot_taken' };
  }
  const opened: OpenedGrant = {
    status: slotTaken ? 'pending' : 'active',
    wageringRequired,
    terms: await readFullGrantTerms(deps, tx, args),
  };

  const inserted = await insertGrant(tx, args, opened);
  if (!inserted) {
    const winner = await findReplayedGrant(tx, args, wageringRequired);
    if (!winner) {
      throw new GrantConflictError();
    }
    return winner;
  }

  await recordOpenedGrant(deps, tx, args, { ...opened, grantId: inserted.id });

  return { ok: true, grantId: inserted.id, created: true, status: opened.status };
}

async function readFullGrantTerms(
  deps: GrantDeps,
  tx: DrizzleTx,
  args: ParsedGrantArgs,
): Promise<GrantTermsSnapshot> {
  return {
    ...(await snapshotGrantTerms(tx, args.terms, args.amount)),
    dustThreshold: await readDustThreshold(deps, tx, args.terms.funds, args.currency),
    ...(args.convertedFrom === undefined ? {} : { convertedFrom: args.convertedFrom }),
  };
}

function bucketsOf(args: ParsedGrantArgs) {
  return args.buckets ?? { linked: '0', unlinked: '0' };
}

async function insertGrant(tx: DrizzleTx, args: ParsedGrantArgs, opened: OpenedGrant) {
  const buckets = bucketsOf(args);
  const [inserted] = await tx
    .insert(promoGrant)
    .values({
      userId: args.userId,
      currency: args.currency,
      source: args.source,
      sourceRef: args.sourceRef,
      offerId: args.offerId ?? null,
      terms: opened.terms,
      grantedAmount: args.amount,
      bonusBalance: args.amount,
      wageringRequired: opened.wageringRequired,
      linkedCash: buckets.linked,
      unlinkedCash: buckets.unlinked,
      status: opened.status,
      expiresAt: sql`now() + make_interval(days => ${args.terms.expiryDays})`,
      activatedAt: opened.status === 'active' ? sql`now()` : null,
    })
    .onConflictDoNothing()
    .returning({ id: promoGrant.id });
  return inserted;
}

async function recordOpenedGrant(
  deps: GrantDeps,
  tx: DrizzleTx,
  args: ParsedGrantArgs,
  { grantId, status, wageringRequired, terms }: OpenedGrant & { grantId: string },
) {
  const buckets = bucketsOf(args);
  await tx.insert(promoGrantEntry).values({
    grantId,
    userId: args.userId,
    currency: args.currency,
    type: 'grant',
    bonusAmount: args.amount,
    balanceAfter: args.amount,
  });

  await deps.audit.recordInTransaction(tx, {
    ...(args.actor.type === 'admin' ? { actorId: args.actor.id } : {}),
    actorType: args.actor.type,
    action: 'promo.bonus.granted',
    resourceType: 'promo_grant',
    resourceId: grantId,
    after: {
      userId: args.userId,
      currency: args.currency,
      source: args.source,
      sourceRef: args.sourceRef,
      grantedAmount: args.amount,
      wageringRequired,
      wageringMultiplier: args.terms.wageringMultiplier,
      expiryDays: args.terms.expiryDays,
      weightProfileId: terms.weightProfileId,
      maxBet: terms.maxBet ?? null,
      status,
      linkedCash: buckets.linked,
      unlinkedCash: buckets.unlinked,
      ...(args.terms.funds === undefined ? {} : { funds: args.terms.funds }),
      ...(args.terms.allowPlayerForfeit === undefined
        ? {}
        : { allowPlayerForfeit: args.terms.allowPlayerForfeit }),
      ...(args.convertedFrom === undefined ? {} : { convertedFrom: args.convertedFrom }),
    },
  });
}

async function findReplayedGrant(
  tx: DrizzleTx,
  args: ParsedGrantArgs,
  wageringRequired: string,
): Promise<BonusGrantOutcome | undefined> {
  const [existing] = await tx
    .select({
      id: promoGrant.id,
      currency: promoGrant.currency,
      grantedAmount: promoGrant.grantedAmount,
      wageringRequired: promoGrant.wageringRequired,
      status: promoGrant.status,
    })
    .from(promoGrant)
    .where(
      and(
        eq(promoGrant.userId, args.userId),
        eq(promoGrant.source, args.source),
        eq(promoGrant.sourceRef, args.sourceRef),
      ),
    );
  if (!existing) {
    return undefined;
  }
  const matches =
    existing.currency === args.currency &&
    moneyCompare(existing.grantedAmount, args.amount) === 0 &&
    moneyCompare(existing.wageringRequired, wageringRequired) === 0;
  if (!matches) {
    throw new GrantConflictError();
  }
  return { ok: true, grantId: existing.id, created: false, status: existing.status };
}

async function readDustThreshold(
  deps: GrantDeps,
  tx: DrizzleTx,
  funds: BonusFundSettings | undefined,
  currency: string,
): Promise<string> {
  const usd = (funds ?? DEFAULT_FUND_SETTINGS).dustThresholdUsd;
  if (moneyCompare(usd, '0') <= 0) {
    return '0';
  }
  if (currency === 'USD') {
    return usd;
  }
  return (await deps.rates?.convert(usd, 'USD', currency, tx)) ?? '0';
}

async function snapshotGrantTerms(
  tx: DrizzleTx,
  terms: NonNullable<BonusGrantArgs['terms']>,
  grantedAmount: string,
): Promise<GrantTermsSnapshot> {
  const rows = await tx
    .select({
      profileId: promoWeightProfile.id,
      contributionMode: promoWeightProfile.contributionMode,
      referenceEdge: promoWeightProfile.referenceEdge,
      version: promoWeightProfile.version,
      scope: promoWeight.scope,
      scopeRef: promoWeight.scopeRef,
      contributionPercent: promoWeight.contributionPercent,
    })
    .from(promoWeightProfile)
    .leftJoin(promoWeight, eq(promoWeight.profileId, promoWeightProfile.id))
    .where(
      terms.weightProfileId === undefined
        ? eq(promoWeightProfile.name, DEFAULT_WEIGHT_PROFILE_NAME)
        : eq(promoWeightProfile.id, terms.weightProfileId),
    );

  const profile = rows[0];
  if (profile === undefined) {
    throw new WagerWeightProfileNotFoundError(terms.weightProfileId ?? DEFAULT_WEIGHT_PROFILE_NAME);
  }
  const weights = rows.flatMap((r) =>
    r.scope && r.contributionPercent
      ? [{ scope: r.scope, scopeRef: r.scopeRef, contributionPercent: r.contributionPercent }]
      : [],
  );
  const hasUsableWeight = weights.some((w) => moneyCompare(w.contributionPercent, '0') > 0);
  if (!hasUsableWeight) {
    throw new UnusableWeightProfileError();
  }
  const maxBet = resolveMaxBet(grantedAmount, terms);
  return {
    ...terms,
    weightProfileId: profile.profileId,
    weights,
    contributionMode: profile.contributionMode,
    ...(profile.referenceEdge === null ? {} : { referenceEdge: profile.referenceEdge }),
    weightProfileVersion: profile.version,
    ...(maxBet === null ? {} : { maxBet }),
  };
}
