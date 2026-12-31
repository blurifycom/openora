import { and, asc, desc, eq, or, sql } from 'drizzle-orm';
import {
  type AuditWritePort,
  MONEY_SCALE,
  type BonusGrantCommands,
  type BonusGrantConversion,
  type BonusGrantTerms,
  type ExchangeRateReader,
  type GrantConcurrencyMode,
  type PageQuery,
  type PlayEligibilityPort,
  type Uuid,
  type WalletReader,
} from '@openora/core/contracts';
import {
  createDomainError,
  findOneOrThrow,
  isPositiveMoney,
  makeConflictError,
  makeNotFoundError,
  moneyScaleBy,
  moneyCompare,
  moneyDivide,
  moneySubtract,
  pageToOffset,
  serializeRow,
  type DrizzleService,
  type DrizzleTx,
} from '@openora/core/server';
import {
  ALL_CURRENCIES_DENOMINATION,
  type CreatePromoOfferInput,
  type PlayerOffer,
  type PromoOffer,
  type PublicOffer,
  type UpdatePromoOfferInput,
} from '../contract/index.js';
import {
  promoGrant,
  promoGrantDeposit,
  promoOffer,
  promoOptIn,
  promoOptInDeposit,
  promoWeightProfile,
  type PromoGrant,
  type PromoOffer as PromoOfferRow,
  type PromoOptIn as PromoOptInRow,
} from '../schema/index.js';
import { maxBetTermsIssues } from '../shared/max-bet.js';
import { BonusSlotTakenError, isSlotTaken } from '../shared/grant-slot.js';
import { DEFAULT_FUND_SETTINGS, depositBuckets, wageringBase } from '../shared/fund-buckets.js';
import { offerIneligibility } from '../shared/offer-eligibility.js';
import { convertOfferAmounts, hasRepresentableMaxBet } from '../shared/offer-denomination.js';

export const OfferNotFoundError = makeNotFoundError('Offer');
export const OfferKeyTakenError = makeConflictError(
  'OfferKeyTakenError',
  'An offer with this key already exists',
);
export const OfferNotEligibleError = makeConflictError(
  'OfferNotEligibleError',
  'This offer is not open to you',
);
export const OfferClaimedError = makeConflictError(
  'OfferClaimedError',
  'This offer cannot be re-denominated while players hold claims on it',
);

export const OfferWeightProfileArchivedError = makeConflictError(
  'OfferWeightProfileArchivedError',
  'This offer uses an archived wagering weight profile; restore the profile or choose another',
);

export const InvalidOfferTermsError = createDomainError<[reason: string]>(
  'InvalidOfferTermsError',
  (reason) => reason,
);

const DATE_FIELDS = ['validFrom', 'validUntil', 'createdAt', 'updatedAt'] as const;
const MONEY_FIELDS = ['matchPercent', 'maxGrantAmount', 'minDeposit'] as const;

const isDepositTriggered = sql`${promoOffer.rules} ->> 'periodDays' is null`;

type OfferContext = { isFirstDeposit?: boolean };

type Deposit = { userId: Uuid; amount: string; currency: string; transactionId: Uuid };

type DenominatedOffer = {
  currency: string;
  minDeposit: string;
  maxGrantAmount: string;
  terms: BonusGrantTerms;
  convertedFrom?: BonusGrantConversion;
};

type Unpriced = { unpricedCurrency: string };

type GrantRefusal =
  | { reason: 'no_exchange_rate'; unpricedCurrency: string }
  | { reason: 'unrepresentable_terms' };

type Quote = (currency: string) => Promise<{ rate: string; asOf: string } | null>;

type FirstDepositFact = boolean | Unpriced | undefined;

const isUnpriced = (fact: FirstDepositFact): fact is Unpriced => typeof fact === 'object';

type OfferServiceDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  grants: BonusGrantCommands;
  wallet: WalletReader;
  playEligibility: PlayEligibilityPort;
  logger: {
    error: (context: object, message: string) => void;
    warn: (context: object, message: string) => void;
  };
  concurrency?: GrantConcurrencyMode;
  rates?: ExchangeRateReader;
};

export type GrantedBonus = {
  userId: Uuid;
  grantId: Uuid;
  currency: string;
  grantedAmount: string;
  wageringRequired: string;
  offerId: Uuid;
};

export class OfferService {
  private readonly drizzle: DrizzleService;
  private readonly audit: AuditWritePort;
  private readonly grants: BonusGrantCommands;
  private readonly wallet: WalletReader;
  private readonly playEligibility: PlayEligibilityPort;
  private readonly logger: OfferServiceDeps['logger'];
  private readonly concurrency: GrantConcurrencyMode;
  private readonly rates: ExchangeRateReader | undefined;

  constructor({
    drizzle,
    audit,
    grants,
    wallet,
    playEligibility,
    logger,
    concurrency = 'multiple',
    rates,
  }: OfferServiceDeps) {
    this.drizzle = drizzle;
    this.audit = audit;
    this.grants = grants;
    this.wallet = wallet;
    this.playEligibility = playEligibility;
    this.logger = logger;
    this.concurrency = concurrency;
    this.rates = rates;
  }

  async listForAdmin(query: PageQuery & { status?: PromoOffer['status'] }): Promise<PromoOffer[]> {
    const rows = await this.drizzle.db
      .select()
      .from(promoOffer)
      .where(query.status === undefined ? undefined : eq(promoOffer.status, query.status))
      .orderBy(desc(promoOffer.createdAt))
      .limit(query.limit)
      .offset(pageToOffset(query.page, query.limit));
    return rows.map(toOffer);
  }

  async create(adminId: Uuid, input: CreatePromoOfferInput): Promise<PromoOffer> {
    assertCoherentTerms(input.terms);
    assertDenomination(input);
    assertPeriodicMatch(input);
    return this.drizzle.db.transaction(async (tx) => {
      await this.assertWeightProfileOpen(tx, input);
      const inserted = await tx
        .insert(promoOffer)
        .values({
          key: input.key,
          name: input.name,
          status: input.status,
          currency: input.currency,
          allCurrencies: input.allCurrencies,
          matchPercent: input.matchPercent,
          maxGrantAmount: input.maxGrantAmount,
          minDeposit: input.minDeposit,
          terms: input.terms,
          rules: input.rules,
          requiresOptIn: input.requiresOptIn,
          ...toPatch({ validFrom: input.validFrom, validUntil: input.validUntil }),
        })
        .onConflictDoNothing({ target: promoOffer.key })
        .returning();
      const created = findOneOrThrow(inserted, new OfferKeyTakenError());
      await this.audit.recordInTransaction(tx, {
        actorId: adminId,
        actorType: 'admin',
        action: 'promo.offer.created',
        resourceType: 'promo_offer',
        resourceId: created.id,
        after: toOffer(created),
      });
      return toOffer(created);
    });
  }

  async update(adminId: Uuid, input: UpdatePromoOfferInput): Promise<PromoOffer> {
    const { id, ...patch } = input;
    if (patch.terms) {
      assertCoherentTerms(patch.terms);
    }
    return this.drizzle.db.transaction(async (tx) => {
      const before = await this.requireOffer(tx, id);
      assertDenomination({
        currency: patch.currency ?? before.currency,
        allCurrencies: patch.allCurrencies ?? before.allCurrencies,
        terms: patch.terms ?? before.terms,
      });
      assertPeriodicMatch({
        matchPercent: patch.matchPercent ?? before.matchPercent,
        rules: patch.rules ?? before.rules,
      });
      if (
        (patch.currency !== undefined && patch.currency !== before.currency) ||
        (patch.allCurrencies !== undefined && patch.allCurrencies !== before.allCurrencies)
      ) {
        const [claimed] = await tx
          .select({ id: promoOptIn.id })
          .from(promoOptIn)
          .where(eq(promoOptIn.offerId, id))
          .limit(1);
        if (claimed) {
          throw new OfferClaimedError();
        }
      }
      await this.assertWeightProfileOpen(tx, {
        status: patch.status ?? before.status,
        terms: patch.terms ?? before.terms,
      });
      const [updated] = await tx
        .update(promoOffer)
        .set(toPatch(patch))
        .where(eq(promoOffer.id, id))
        .returning();
      const after = toOffer(findOneOrThrow(updated ? [updated] : [], new OfferNotFoundError(id)));
      await this.audit.recordInTransaction(tx, {
        actorId: adminId,
        actorType: 'admin',
        action: 'promo.offer.updated',
        resourceType: 'promo_offer',
        resourceId: id,
        before: toOffer(before),
        after,
      });
      return after;
    });
  }

  private async assertWeightProfileOpen(
    tx: DrizzleTx,
    { status, terms }: Pick<PromoOfferRow, 'status' | 'terms'>,
  ) {
    if (status === 'archived' || terms.weightProfileId === undefined) {
      return;
    }
    const [profile] = await tx
      .select({ archivedAt: promoWeightProfile.archivedAt })
      .from(promoWeightProfile)
      .where(eq(promoWeightProfile.id, terms.weightProfileId))
      .for('share');
    if (profile?.archivedAt) {
      throw new OfferWeightProfileArchivedError();
    }
  }

  private async offerFacts(userId: Uuid, context: OfferContext): Promise<OfferContext> {
    if (context.isFirstDeposit !== undefined) {
      return context;
    }
    const lifetime = await this.wallet.getLifetimeDeposit(userId);
    return { ...context, isFirstDeposit: lifetime !== null && moneyCompare(lifetime, '0') === 0 };
  }

  private async isFirstDepositByLifetimeTotal(userId: Uuid, depositAmount: string, tx?: unknown) {
    const lifetime = await this.wallet.getLifetimeDeposit(userId, tx);
    return lifetime !== null && moneyCompare(lifetime, depositAmount) === 0;
  }

  private async firstQualifying(
    userId: Uuid,
    offer: PromoOfferRow,
    context: OfferContext,
    scope: { tx?: DrizzleTx; before?: Uuid; quote: Quote },
  ): Promise<FirstDepositFact> {
    if (
      !offer.rules.firstDepositOnly ||
      context.isFirstDeposit !== undefined ||
      !this.wallet.hasQualifyingDeposit
    ) {
      return undefined;
    }
    const currencies = offer.allCurrencies
      ? (await this.wallet.getDepositsByCurrency(userId, scope.tx)).map((row) => row.currency)
      : [offer.currency];
    let unpriced: Unpriced | undefined;
    for (const currency of currencies) {
      const priced = await this.denominate(offer, currency, scope.quote);
      if (priced === null) {
        unpriced ??= { unpricedCurrency: currency };
        continue;
      }
      const earlier = await this.wallet.hasQualifyingDeposit(
        userId,
        { currency, minAmount: priced.minDeposit, before: scope.before },
        scope.tx,
      );
      if (earlier) {
        return false;
      }
    }
    return unpriced ?? true;
  }

  private quotes(tx?: DrizzleTx): Quote {
    const seen = new Map<string, ReturnType<Quote>>();
    return (currency) => {
      const known = seen.get(currency);
      if (known !== undefined) {
        return known;
      }
      const pending = this.rates
        ? this.rates.getRate(ALL_CURRENCIES_DENOMINATION, currency, tx)
        : Promise.resolve(null);
      seen.set(currency, pending);
      return pending;
    };
  }

  private async denominate(
    offer: PromoOfferRow,
    currency: string,
    quote: Quote,
  ): Promise<DenominatedOffer | null> {
    const own = {
      currency,
      minDeposit: offer.minDeposit,
      maxGrantAmount: offer.maxGrantAmount,
      terms: offer.terms,
    };
    if (!offer.allCurrencies || currency === offer.currency) {
      return own;
    }
    const priced = await quote(currency);
    if (priced === null || !isPositiveMoney(priced.rate)) {
      return null;
    }
    return {
      ...own,
      ...convertOfferAmounts(own, priced.rate),
      convertedFrom: {
        currency: offer.currency,
        rate: priced.rate,
        asOf: priced.asOf,
        minDeposit: offer.minDeposit,
        maxGrantAmount: offer.maxGrantAmount,
      },
    };
  }

  async listForPlayer(userId: Uuid, context: OfferContext = {}): Promise<PlayerOffer[]> {
    const rows = await this.drizzle.db
      .select({ offer: promoOffer, optIn: promoOptIn })
      .from(promoOffer)
      .leftJoin(
        promoOptIn,
        and(eq(promoOptIn.offerId, promoOffer.id), eq(promoOptIn.userId, userId)),
      )
      .where(eq(promoOffer.status, 'active'))
      .orderBy(asc(promoOffer.minDeposit));

    const at = new Date();
    const facts = await this.offerFacts(userId, context);
    const quote = this.quotes();
    const open: PlayerOffer[] = [];
    for (const { offer, optIn } of rows) {
      const isFirstDeposit = firstDepositOf(
        await this.firstQualifying(userId, offer, context, { quote }),
        facts.isFirstDeposit,
      );
      if (offerIneligibility({ offer: toOffer(offer), at, ...facts, isFirstDeposit }) === null) {
        open.push(toPlayerOffer(offer, optIn));
      }
    }
    return open;
  }

  async listPublic(): Promise<PublicOffer[]> {
    const rows = await this.drizzle.db
      .select()
      .from(promoOffer)
      .where(eq(promoOffer.status, 'active'))
      .orderBy(asc(promoOffer.minDeposit));
    const at = new Date();
    return rows
      .filter(
        (offer) => offerIneligibility({ offer: toOffer(offer), at, isFirstDeposit: true }) === null,
      )
      .map(toPublicOffer);
  }

  async optIn(userId: Uuid, offerId: Uuid, context: OfferContext = {}): Promise<PlayerOffer> {
    if (await this.playEligibility.isRestricted(userId)) {
      throw new OfferNotEligibleError();
    }
    const facts = await this.offerFacts(userId, context);
    return this.drizzle.db.transaction(async (tx) => {
      const offer = await this.requireOffer(tx, offerId);
      const isFirstDeposit = firstDepositOf(
        await this.firstQualifying(userId, offer, context, { tx, quote: this.quotes(tx) }),
        facts.isFirstDeposit,
      );
      const refusal = offerIneligibility({
        offer: toOffer(offer),
        at: new Date(),
        ...facts,
        isFirstDeposit,
      });
      if (refusal !== null) {
        throw new OfferNotEligibleError();
      }
      if (
        offer.rules.periodDays === undefined &&
        !offer.allCurrencies &&
        (await isSlotTaken(tx, this.concurrency, {
          userId,
          currency: offer.currency,
          source: 'deposit',
        }))
      ) {
        throw new BonusSlotTakenError();
      }
      const [claimed] = await tx
        .insert(promoOptIn)
        .values({ userId, offerId })
        .onConflictDoNothing()
        .returning({ id: promoOptIn.id });
      if (claimed) {
        await this.audit.recordInTransaction(tx, {
          actorId: userId,
          actorType: 'player',
          action: 'promo.offer.claimed',
          resourceType: 'promo_opt_in',
          resourceId: claimed.id,
          after: { offerId, offerKey: offer.key },
        });
      }
      const [row] = await tx
        .select()
        .from(promoOptIn)
        .where(and(eq(promoOptIn.userId, userId), eq(promoOptIn.offerId, offerId)));
      return toPlayerOffer(offer, row ?? null);
    });
  }

  async applyDeposit(
    tx: DrizzleTx,
    deposit: Deposit,
    context: OfferContext = {},
  ): Promise<GrantedBonus[]> {
    const isFirstDeposit = this.wallet.isFirstDeposit
      ? await this.wallet.isFirstDeposit(deposit.userId, deposit.transactionId, tx)
      : await this.isFirstDepositByLifetimeTotal(deposit.userId, deposit.amount, tx);
    const isRestricted = await this.playEligibility.isRestricted(deposit.userId, tx);
    const at = new Date();
    const quote = this.quotes(tx);
    const granted: GrantedBonus[] = [];
    let realBalance: string | null = null;
    const currentRealBalance = async () => {
      realBalance ??=
        (await this.wallet.getBalances(deposit.userId, tx)).balances.find(
          (row) => row.currency === deposit.currency,
        )?.balance ?? '0';
      return realBalance;
    };

    for (const { optIn, offer } of await this.claimsFor(tx, deposit)) {
      if (!offer.allCurrencies && offer.currency !== deposit.currency) {
        continue;
      }
      const [counted] = await tx
        .insert(promoOptInDeposit)
        .values({ optInId: optIn.id, transactionId: deposit.transactionId, amount: deposit.amount })
        .onConflictDoNothing()
        .returning({ id: promoOptInDeposit.id });
      if (!counted) {
        continue;
      }

      if (isRestricted) {
        continue;
      }

      const first = await this.firstQualifying(deposit.userId, offer, context, {
        tx,
        before: deposit.transactionId,
        quote,
      });
      const priced = await this.denominate(offer, deposit.currency, quote);
      const refusal = offerIneligibility({
        offer:
          priced === null
            ? toOffer(offer)
            : { ...toOffer(offer), currency: priced.currency, minDeposit: priced.minDeposit },
        at,
        isFirstDeposit: first === undefined ? isFirstDeposit : first !== false,
        ...(priced === null
          ? {}
          : { deposit: { amount: deposit.amount, currency: deposit.currency } }),
        ...context,
      });
      if (refusal !== null) {
        continue;
      }
      if (priced === null || isUnpriced(first)) {
        await this.refuseGrant(tx, {
          deposit,
          offer,
          grantRefusal: {
            reason: 'no_exchange_rate',
            unpricedCurrency: isUnpriced(first) ? first.unpricedCurrency : deposit.currency,
          },
        });
        continue;
      }
      if (!hasRepresentableMaxBet(priced.terms)) {
        await this.refuseGrant(tx, {
          deposit,
          offer,
          grantRefusal: { reason: 'unrepresentable_terms' },
        });
        continue;
      }

      const funds = priced.terms.funds ?? DEFAULT_FUND_SETTINGS;
      const buckets = depositBuckets({
        deposit: deposit.amount,
        matchPercent: offer.matchPercent,
        maxGrantAmount: priced.maxGrantAmount,
        decimals: funds.decimals,
      });
      const amount = buckets.bonus;
      if (moneyCompare(amount, '0') <= 0) {
        continue;
      }

      const unlinked =
        funds.existingBalance === 'locked'
          ? positiveOrZero(moneySubtract(await currentRealBalance(), buckets.linked))
          : buckets.unlinked;
      const wageringRequired = moneyScaleBy(
        wageringBase(funds.rolloverBase, buckets),
        priced.terms.wageringMultiplier,
      );
      const created = await this.grants.grant(tx, {
        userId: deposit.userId,
        currency: priced.currency,
        amount,
        buckets: { linked: buckets.linked, unlinked },
        wageringRequired,
        source: 'deposit',
        sourceRef: `${deposit.transactionId}:${offer.id}`,
        actor: { type: 'system' },
        offerId: offer.id,
        terms: priced.terms,
        ...(priced.convertedFrom === undefined ? {} : { convertedFrom: priced.convertedFrom }),
        onSlotTaken: 'refuse',
      });
      if (!created.ok && created.reason === 'slot_taken') {
        continue;
      }
      if (!created.ok) {
        this.logger.error(
          { userId: deposit.userId, offerId: offer.id, reason: created.reason },
          'promo offer grant refused',
        );
        continue;
      }
      await tx
        .update(promoOptIn)
        .set({
          accumulatedDeposit: priced.convertedFrom
            ? moneyDivide(deposit.amount, priced.convertedFrom.rate)
            : deposit.amount,
          grantId: created.grantId,
        })
        .where(eq(promoOptIn.id, optIn.id));
      granted.push({
        userId: deposit.userId,
        grantId: created.grantId,
        currency: priced.currency,
        grantedAmount: amount,
        wageringRequired,
        offerId: offer.id,
      });
    }

    const earned = granted.find((bonus) => bonus.currency === deposit.currency);
    if (earned) {
      await this.countDeposit(tx, deposit, earned.grantId);
    } else if (!isRestricted) {
      await this.addToUnlinked(tx, deposit);
    }
    return granted;
  }

  private async refuseGrant(
    tx: DrizzleTx,
    {
      deposit,
      offer,
      grantRefusal,
    }: { deposit: Deposit; offer: PromoOfferRow; grantRefusal: GrantRefusal },
  ) {
    const refusal = {
      userId: deposit.userId,
      offerKey: offer.key,
      depositTransactionId: deposit.transactionId,
      depositCurrency: deposit.currency,
      offerCurrency: offer.currency,
      ...grantRefusal,
    };
    this.logger.warn({ ...refusal, offerId: offer.id }, 'promo offer grant refused');
    await this.audit.recordInTransaction(tx, {
      actorType: 'system',
      action: 'promo.bonus.grant_refused',
      resourceType: 'promo_offer',
      resourceId: offer.id,
      after: refusal,
    });
  }

  private async addToUnlinked(tx: DrizzleTx, deposit: Deposit) {
    const [grant] = await tx
      .select({ id: promoGrant.id })
      .from(promoGrant)
      .where(
        and(
          eq(promoGrant.userId, deposit.userId),
          eq(promoGrant.currency, deposit.currency),
          eq(promoGrant.status, 'active'),
          sql`${promoGrant.expiresAt} > now()`,
        ),
      )
      .orderBy(asc(promoGrant.expiresAt), asc(promoGrant.createdAt), asc(promoGrant.id))
      .limit(1)
      .for('update');
    if (!grant || !(await this.countDeposit(tx, deposit, grant.id))) {
      return;
    }
    await tx
      .update(promoGrant)
      .set({ unlinkedCash: sql`${promoGrant.unlinkedCash} + ${deposit.amount}::numeric` })
      .where(eq(promoGrant.id, grant.id));
  }

  private async countDeposit(
    tx: DrizzleTx,
    deposit: { amount: string; transactionId: Uuid },
    grantId: PromoGrant['id'],
  ): Promise<boolean> {
    const inserted = await tx
      .insert(promoGrantDeposit)
      .values({ transactionId: deposit.transactionId, grantId, amount: deposit.amount })
      .onConflictDoNothing()
      .returning({ transactionId: promoGrantDeposit.transactionId });
    return inserted.length > 0;
  }

  private async claimsFor(
    tx: DrizzleTx,
    deposit: { userId: Uuid; currency: string },
  ): Promise<{ optIn: PromoOptInRow; offer: PromoOfferRow }[]> {
    const automatic = await tx
      .select({ id: promoOffer.id })
      .from(promoOffer)
      .where(
        and(
          eq(promoOffer.status, 'active'),
          eq(promoOffer.requiresOptIn, false),
          or(eq(promoOffer.allCurrencies, true), eq(promoOffer.currency, deposit.currency)),
          isDepositTriggered,
        ),
      );
    if (automatic.length > 0) {
      await tx
        .insert(promoOptIn)
        .values(automatic.map(({ id }) => ({ userId: deposit.userId, offerId: id })))
        .onConflictDoNothing();
    }

    return tx
      .select({ optIn: promoOptIn, offer: promoOffer })
      .from(promoOptIn)
      .innerJoin(promoOffer, eq(promoOffer.id, promoOptIn.offerId))
      .where(
        and(
          eq(promoOptIn.userId, deposit.userId),
          sql`${promoOptIn.grantId} is null`,
          isDepositTriggered,
        ),
      )
      .for('update', { of: promoOptIn });
  }

  private async requireOffer(tx: DrizzleTx, id: Uuid): Promise<PromoOfferRow> {
    const [row] = await tx.select().from(promoOffer).where(eq(promoOffer.id, id)).for('update');
    if (!row) {
      throw new OfferNotFoundError(id);
    }
    return row;
  }
}

export function assertCoherentTerms(terms: PromoOffer['terms']) {
  const [issue] = maxBetTermsIssues(terms);
  if (issue !== undefined) {
    throw new InvalidOfferTermsError(issue);
  }
}

function assertDenomination(offer: Pick<PromoOffer, 'currency' | 'allCurrencies' | 'terms'>) {
  if (!offer.allCurrencies) {
    return;
  }
  if (offer.currency !== ALL_CURRENCIES_DENOMINATION) {
    throw new InvalidOfferTermsError(
      `an all-currencies offer states its amounts in ${ALL_CURRENCIES_DENOMINATION}; set currency to ${ALL_CURRENCIES_DENOMINATION}`,
    );
  }
  if ((offer.terms.funds?.decimals ?? DEFAULT_FUND_SETTINGS.decimals) < MONEY_SCALE) {
    throw new InvalidOfferTermsError(
      `an all-currencies offer grants in every currency; leave funds.decimals at ${MONEY_SCALE}`,
    );
  }
}

export function assertPeriodicMatch({
  matchPercent,
  rules,
}: Pick<PromoOffer, 'matchPercent' | 'rules'>) {
  if (rules.periodDays !== undefined && moneyCompare(matchPercent, '100') > 0) {
    throw new InvalidOfferTermsError('an offer with rules.periodDays cannot match above 100');
  }
}

const firstDepositOf = (fact: FirstDepositFact, fallback: boolean | undefined) =>
  fact === undefined ? fallback : fact === true;

const positiveOrZero = (amount: string) => (moneyCompare(amount, '0') > 0 ? amount : '0');

function toOffer(row: PromoOfferRow): PromoOffer {
  return serializeRow(row, { dateFields: [...DATE_FIELDS], decimalFields: [...MONEY_FIELDS] });
}

function toPlayerOffer(row: PromoOfferRow, optIn: PromoOptInRow | null): PlayerOffer {
  return {
    ...toPublicOffer(row),
    optedIn: optIn !== null,
    claimed: optIn !== null && optIn.grantId !== null,
    accumulatedDeposit: optIn?.accumulatedDeposit ?? '0',
  };
}

export function toPublicOffer(row: PromoOfferRow): PublicOffer {
  const offer = toOffer(row);
  return {
    id: offer.id,
    key: offer.key,
    name: offer.name,
    currency: offer.currency,
    allCurrencies: offer.allCurrencies,
    matchPercent: offer.matchPercent,
    maxGrantAmount: offer.maxGrantAmount,
    minDeposit: offer.minDeposit,
    requiresOptIn: offer.requiresOptIn,
    validUntil: offer.validUntil,
    wageringMultiplier: offer.terms.wageringMultiplier,
    expiryDays: offer.terms.expiryDays,
    maxBet: offer.terms.maxBet ?? null,
    maxBetRate: offer.terms.maxBetRate ?? null,
    maxBetFloor: offer.terms.maxBetFloor ?? null,
    maxBetCeiling: offer.terms.maxBetCeiling ?? null,
  };
}

export function toPatch({ validFrom, validUntil, ...rest }: Partial<CreatePromoOfferInput>) {
  return {
    ...rest,
    ...(validFrom === undefined
      ? {}
      : { validFrom: validFrom === null ? null : new Date(validFrom) }),
    ...(validUntil === undefined
      ? {}
      : { validUntil: validUntil === null ? null : new Date(validUntil) }),
  };
}
