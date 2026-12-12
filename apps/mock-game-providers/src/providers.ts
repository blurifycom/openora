import { createHash } from 'node:crypto';
import { formatAmount, type SupportedCurrency } from './money.js';
import { rtpOf, type ProviderId, type ProviderVariant } from './variants.js';

export const deterministicUuid = (input: string): string => {
  const hex = createHash('sha256').update(input, 'utf8').digest('hex');
  const variantNibble = ((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80)
    .toString(16)
    .padStart(2, '0');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${variantNibble}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

export type MockGame = {
  readonly gameId: string;
  readonly name: string;
  readonly language: string;
  readonly rtp: number;
};

export const buildCatalogue = (variant: ProviderVariant, seed: string): readonly MockGame[] => {
  const languages = variant.languages;
  const baseRtp = rtpOf(variant);
  return Array.from({ length: variant.gameCount }, (_unused, index) => {
    const language = languages[index % languages.length] ?? 'en';
    return {
      gameId: deterministicUuid(`${seed}:${variant.id}:game:${index}`),
      name: `${variant.id}-game-${String(index + 1).padStart(2, '0')}`,
      language,
      rtp: Number((baseRtp + ((index % 7) - 3) * 0.001).toFixed(4)),
    };
  });
};

export const findGame = (catalogue: readonly MockGame[], gameId: string): MockGame | undefined =>
  catalogue.find((game) => game.gameId === gameId);

export type WinComputation = {
  readonly seed: string;
  readonly providerId: ProviderId;
  readonly externalRoundId: string;
  readonly currency: SupportedCurrency;
  readonly betMinor: bigint;
  readonly rtpScaled: number;
};

export type WinOutcome = {
  readonly winMinor: bigint;
  readonly winAmount: string;
  readonly multiplier: string;
};

const MULTIPLIER_SCALE = 1_000_000n;
const TWO_TO_64 = 2n ** 64n;

const formatMultiplier = (multiplierMicro: bigint): string => {
  const whole = multiplierMicro / MULTIPLIER_SCALE;
  const fraction = (multiplierMicro % MULTIPLIER_SCALE).toString().padStart(6, '0');
  return `${whole}.${fraction}`;
};

export const computeWinOutcome = (input: WinComputation): WinOutcome => {
  const digest = createHash('sha256')
    .update(`${input.seed}:${input.providerId}:${input.externalRoundId}`, 'utf8')
    .digest();
  const random = digest.readBigUInt64BE(0);
  const multiplierMicro =
    (random * 3n * MULTIPLIER_SCALE * BigInt(input.rtpScaled)) / (TWO_TO_64 * 15_000n);
  const winMinor = (input.betMinor * multiplierMicro) / MULTIPLIER_SCALE;
  return {
    winMinor,
    winAmount: formatAmount(input.currency, winMinor),
    multiplier: formatMultiplier(multiplierMicro),
  };
};
