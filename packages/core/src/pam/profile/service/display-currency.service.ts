import { eq } from 'drizzle-orm';
import type { User, WalletBalanceReading } from '@openora/core/contracts';
import { foldAsync, moneyCompare } from '@openora/core/server';
import type {
  DisplayCurrencyInfo,
  SetDisplayCurrencyInput,
  SetDisplayDecimalPlacesInput,
} from '../contract/index.js';
import { player } from '../schema/index.js';
import { type ProfileDeps, ensureProfileRow } from './get-profile.service.js';
import { UnsupportedDisplayCurrencyError, ProfileUserNotFoundError } from './profile.errors.js';

const VALUE_COMPARISON_CURRENCY = 'USD';

function toDisplayCurrencyInfo(
  { supportedDisplayCurrencies }: ProfileDeps,
  currency: string,
  decimalPlaces: DisplayCurrencyInfo['decimalPlaces'],
): DisplayCurrencyInfo {
  return { currency, supported: [...supportedDisplayCurrencies], decimalPlaces };
}

export async function getMyDisplayCurrency(
  deps: ProfileDeps,
  userId: User['id'],
): Promise<DisplayCurrencyInfo> {
  const { row } = await ensureProfileRow(deps, userId);
  return toDisplayCurrencyInfo(
    deps,
    await resolveEffectiveDisplayCurrency(deps, userId, row),
    row.displayDecimalPlaces,
  );
}

export async function setMyDisplayCurrency(
  deps: ProfileDeps,
  userId: User['id'],
  input: SetDisplayCurrencyInput,
): Promise<DisplayCurrencyInfo> {
  if (!deps.supportedDisplayCurrencies.includes(input.currency)) {
    throw new UnsupportedDisplayCurrencyError(input.currency);
  }

  const { row } = await ensureProfileRow(deps, userId);
  const before = row.displayCurrency;

  await deps.drizzle.db.transaction(async (tx) => {
    await tx
      .update(player)
      .set({ displayCurrency: input.currency })
      .where(eq(player.userId, userId));

    await deps.audit.recordInTransaction(tx, {
      actorId: userId,
      actorType: 'player',
      action: 'player.display_currency.set',
      resourceType: 'player',
      resourceId: row.id,
      before: { displayCurrency: before },
      after: { displayCurrency: input.currency },
    });
  });

  return toDisplayCurrencyInfo(deps, input.currency, row.displayDecimalPlaces);
}

export async function setMyDisplayDecimalPlaces(
  deps: ProfileDeps,
  userId: User['id'],
  input: SetDisplayDecimalPlacesInput,
): Promise<DisplayCurrencyInfo> {
  await ensureProfileRow(deps, userId);

  const row = await deps.drizzle.db.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(player)
      .where(eq(player.userId, userId))
      .limit(1)
      .for('update');
    if (!locked) {
      throw new ProfileUserNotFoundError(userId);
    }

    await tx
      .update(player)
      .set({ displayDecimalPlaces: input.decimalPlaces })
      .where(eq(player.id, locked.id));

    await deps.audit.recordInTransaction(tx, {
      actorId: userId,
      actorType: 'player',
      action: 'player.display_decimal_places.set',
      resourceType: 'player',
      resourceId: locked.id,
      before: { displayDecimalPlaces: locked.displayDecimalPlaces },
      after: { displayDecimalPlaces: input.decimalPlaces },
    });
    return { ...locked, displayDecimalPlaces: input.decimalPlaces };
  });

  return toDisplayCurrencyInfo(
    deps,
    await resolveEffectiveDisplayCurrency(deps, userId, row),
    row.displayDecimalPlaces,
  );
}

async function resolveEffectiveDisplayCurrency(
  deps: ProfileDeps,
  userId: User['id'],
  row: { displayCurrency: string | null },
): Promise<string> {
  if (row.displayCurrency && deps.supportedDisplayCurrencies.includes(row.displayCurrency)) {
    return row.displayCurrency;
  }

  const { activeCurrency, balances } = await deps.walletReader.getBalances(userId);
  const mostValuable = await mostValuableCurrency(deps, balances);
  return mostValuable ?? activeCurrency;
}

async function mostValuableCurrency(
  deps: ProfileDeps,
  balances: WalletBalanceReading[],
): Promise<string | null> {
  const best = await foldAsync(balances, {
    seed: null as { currency: string; value: string } | null,
    step: async (richest, { balance, currency }) => {
      if (moneyCompare(balance, '0') <= 0) {
        return richest;
      }
      const value = await deps.exchangeRateReader.convert(
        balance,
        currency,
        VALUE_COMPARISON_CURRENCY,
      );
      const isRicher = value !== null && (!richest || moneyCompare(value, richest.value) > 0);
      return isRicher ? { currency, value } : richest;
    },
  });
  return best?.currency ?? null;
}
