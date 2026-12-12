import { randomUUID } from 'node:crypto';
import type { Context } from 'hono';
import {
  betPayload,
  reversePayload,
  winPayload,
  type CallbackDispatcher,
  type RoundPayloadInput,
} from '../callbacks.js';
import type { MockProvidersConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { formatAmount, parseAmount, quantizeAmount, type SupportedCurrency } from '../money.js';
import { matchesSecret } from '../signatures.js';
import type { MockRound, MockState } from '../state.js';
import type { FaultProfile, OperatorRequestView, ProviderVariant } from '../variants.js';

export type RouteDeps = {
  readonly config: MockProvidersConfig;
  readonly state: MockState;
  readonly dispatcher: CallbackDispatcher;
  readonly logger: Logger;
};

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export const operatorView = (context: Context): OperatorRequestView => ({
  headers: Object.fromEntries(context.req.raw.headers.entries()),
  query: context.req.query(),
});

export const adminAuthorized = (deps: RouteDeps, context: Context): boolean =>
  matchesSecret(context.req.header('x-admin-token'), deps.config.adminToken);

export const readJson = async (context: Context): Promise<unknown> =>
  context.req.json().catch(() => undefined);

export const requestId = (): string => randomUUID();

export const nowSeconds = (): number => Math.floor(Date.now() / 1000);

export const providerSecret = (deps: RouteDeps, variant: ProviderVariant): string =>
  deps.config.providerSecrets[variant.id];

export type AmountResolution =
  | { readonly status: 'ok'; readonly minor: bigint; readonly amount: string }
  | { readonly status: 'invalid' }
  | { readonly status: 'precision' };

export const resolveAmount = (
  currency: SupportedCurrency,
  raw: string,
  toleratePrecision: boolean,
): AmountResolution => {
  const parsed = parseAmount(currency, raw);
  if (parsed.status === 'ok') {
    return { status: 'ok', minor: parsed.minor, amount: formatAmount(currency, parsed.minor) };
  }
  if (parsed.status === 'invalid') {
    return { status: 'invalid' };
  }
  if (!toleratePrecision) {
    return { status: 'precision' };
  }
  const quantized = quantizeAmount(currency, raw);
  if (quantized === null) {
    return { status: 'invalid' };
  }
  return { status: 'ok', minor: quantized, amount: formatAmount(currency, quantized) };
};

export const applyLatency = async (
  variant: ProviderVariant,
  faults: FaultProfile,
): Promise<void> => {
  const delay = variant.baseLatencyMs + faults.latencyMs;
  if (delay > 0) {
    await sleep(delay);
  }
};

export const toRoundPayloadInput = (round: MockRound): RoundPayloadInput => ({
  providerId: round.providerId,
  externalRoundId: round.externalRoundId,
  userId: round.userId,
  gameId: round.gameId,
  currency: round.currency,
});

export const emitBet = (deps: RouteDeps, round: MockRound): void => {
  if (round.betDelivered) {
    return;
  }
  round.betDelivered = true;
  deps.dispatcher.dispatch({
    providerId: round.providerId,
    operation: 'bet',
    externalRoundId: round.externalRoundId,
    payload: betPayload({ ...toRoundPayloadInput(round), amount: round.betAmount }),
  });
};

export const emitWin = (deps: RouteDeps, round: MockRound): void => {
  if (round.winDelivered || round.winAmount === null) {
    return;
  }
  round.winDelivered = true;
  deps.dispatcher.dispatch({
    providerId: round.providerId,
    operation: 'win',
    externalRoundId: round.externalRoundId,
    payload: winPayload({
      ...toRoundPayloadInput(round),
      amount: round.winAmount,
      isFinal: round.isFinal,
    }),
  });
};

export const emitReverse = (deps: RouteDeps, round: MockRound): void => {
  if (round.reverseDelivered) {
    return;
  }
  round.reverseDelivered = true;
  deps.dispatcher.dispatch({
    providerId: round.providerId,
    operation: 'reverse',
    externalRoundId: round.externalRoundId,
    payload: reversePayload({
      ...toRoundPayloadInput(round),
      targetRefId: `${round.externalRoundId}:bet`,
    }),
  });
};
