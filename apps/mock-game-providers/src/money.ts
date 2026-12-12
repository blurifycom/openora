import { MoneyAmountSchema } from '@openora/core/contracts';

export const SUPPORTED_CURRENCIES = ['EUR', 'USD', 'BTC', 'ETH'] as const;
export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

export const precisionOf = (currency: SupportedCurrency): number =>
  currency === 'BTC' || currency === 'ETH' ? 8 : 2;

export const formatAmount = (currency: SupportedCurrency, minor: bigint): string => {
  const precision = precisionOf(currency);
  const unit = 10n ** BigInt(precision);
  const negative = minor < 0n;
  const absolute = negative ? -minor : minor;
  const whole = absolute / unit;
  const fraction = (absolute % unit).toString().padStart(precision, '0');
  return `${negative ? '-' : ''}${whole}.${fraction}`;
};

export type AmountParse =
  | { readonly status: 'ok'; readonly minor: bigint }
  | { readonly status: 'invalid' }
  | { readonly status: 'precision' };

export const parseAmount = (currency: SupportedCurrency, raw: string): AmountParse => {
  if (!MoneyAmountSchema.safeParse(raw).success) {
    return { status: 'invalid' };
  }
  const [whole = '', fraction = ''] = raw.split('.');
  const precision = precisionOf(currency);
  if (fraction.length > precision) {
    return { status: 'precision' };
  }
  const minor =
    BigInt(whole) * 10n ** BigInt(precision) + BigInt(fraction.padEnd(precision, '0') || '0');
  return { status: 'ok', minor };
};

export const quantizeAmount = (currency: SupportedCurrency, raw: string): bigint | null => {
  if (!MoneyAmountSchema.safeParse(raw).success) {
    return null;
  }
  const [whole = '', fraction = ''] = raw.split('.');
  const precision = precisionOf(currency);
  const kept = fraction.slice(0, precision).padEnd(precision, '0');
  return BigInt(whole) * 10n ** BigInt(precision) + BigInt(kept || '0');
};

export const defaultStakeMinor = (currency: SupportedCurrency): bigint =>
  10n ** BigInt(precisionOf(currency));

const RATIO_SCALE = 1_000_000n;

export const ratioOf = (partMinor: bigint, wholeMinor: bigint): string => {
  if (wholeMinor === 0n) {
    return '0.000000';
  }
  const scaled = (partMinor * RATIO_SCALE) / wholeMinor;
  return `${scaled / RATIO_SCALE}.${(scaled % RATIO_SCALE).toString().padStart(6, '0')}`;
};
